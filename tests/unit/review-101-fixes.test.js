/**
 * Regressions found by comparing version 1.0.1 with the HP manuals: character motion index,
 * macros, parameter syntax and raster rules of PCL 5 (IG 4, 7, 8, 13, 16, 18), pattern
 * transparency and color patterns (Color TRM ch. 5), soft fonts and search, HP-GL/2 (TRM
 * ch. 19-23), PCL XL (XL20, XL30) and PJL, sheets and the inspector data of a job.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openJob, fromBytes, setFontLoader } from '../../src/lib/index.js';
import { detectLanguage } from '../../src/lib/detect.js';
import { PjlState, pjlSettingsAt } from '../../src/lib/pjl/pjl.js';
import { TrueTypeFont } from '../../src/lib/fonts/truetype.js';
import { queryWords, searchPage } from '../../src/lib/text/search.js';
import { bytes, esc, UEL, pjl, macro, softFont, block, trueTypeSoftFont, assetFont, compositeComponents, withData, cmd } from '../helpers/pcl-builder.js';
import { xlSession, fontHeader as xlFontHeader, gtSegment, trueTypeChar, bitmapChar, brSegment } from '../helpers/pxl-builder.js';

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

// ------------------------------------------------------------------ PCL 5

test('the character motion index stays until the next font change (IG 7-14)', async () => {
  const distance = async (...parts) => {
    const m = await marks(...parts, 'AB', RECT);
    return Math.round(m.at(-1).x - m.at(-3).x);
  };
  assert.equal(await distance(esc('&k20H')), 200);
  assert.equal(await distance('A', esc('&k20H')), 200);
  assert.equal(await distance(esc('&k20H'), esc('(s12H')), 100);
});

test('an overlay macro adds its printer fonts and text to the page (IG 18-6)', async () => {
  const data = pcl(macro(7, esc('*p300x300Y'), 'ABC'), esc('&f7y4X'), RECT);
  await inspect(data, async (j) => {
    assert.equal(j.fonts().requested.length, 1);
    assert.equal((await j.displayList(1)).marks.filter((m) => m.t === 'glyph').length, 3);
    assert.equal((await j.pageText(1)).text, 'ABC');
  });
});

test('parameter values: spaces, 0x5F and unknown binary commands (IG 4-3 to 4-5)', async () => {
  const x = async (...parts) => (await marks(...parts, RECT)).at(-1).x;
  assert.equal(await x(esc('*p600 X')), await x(esc('*p600X')));
  assert.equal(await x(esc('*p600/7X')), await x(esc('*p600X')));
  // the data of an unknown command is skipped, not printed
  assert.equal(await text(esc('(z3W'), 'XYZ', 'A'), 'A');
});

test('values out of range are ignored (IG 5-13, 7-22, 16-10)', async () => {
  const y = async (...parts) => (await marks(...parts, '\n', RECT)).at(-1).y;
  const normal = await y();
  assert.ok(normal > 600);
  assert.equal(await y(esc('&l-5C')), normal);
  assert.equal(await text(esc('&k5G'), 'A\rB'), await text('A\rB'));
});

test('undefined hatch and user patterns draw nothing (IG 16-16, 16-20)', async () => {
  const area = (id, kind) => marks(esc(`*c30a30b${id}g${kind}P`), RECT);
  assert.equal((await area(9, 3)).length, 1);
  assert.equal((await area(77, 4)).length, 1);
  assert.equal((await area(2, 3)).length, 2);
});

test('an odd byte count of compression method 1 is discarded (IG 13-13)', async () => {
  const raster = (...rows) => marks(esc('*t600R'), esc('*r8S'), esc('*r1A'), esc('*b1M'), ...rows, esc('*rC'), RECT);
  const good = withData('*b', 'W', Uint8Array.of(0, 128));
  const m = await raster(withData('*b', 'W', Uint8Array.of(0, 255, 1)), good);
  assert.deepEqual([...m[0].data], [128]);
  assert.equal(m.at(-1).y, 601);
});

test('the sign of a Configure Image Data length is ignored (IG 14-15)', async () => {
  await inspect(pcl(esc('*v-6W'), String.fromCharCode(0, 1, 8, 8, 8, 8), 'A'), async (j) => {
    const c = (await j.commands(0, j.commandCount())).find((x) => /\*v-6W/.test(x.text));
    assert.equal(c.length, 12);
  });
});

// ------------------------------------------------------------------ print model and patterns

test('a user-defined color pattern keeps its palette colors (IG 16-19)', async () => {
  // 8 × 8 pixels of palette index 1 (red in the device RGB palette with 3 planes)
  const pattern = Uint8Array.of(1, 0, 8, 0, 0, 8, 0, 8, ...new Uint8Array(64).fill(1));
  const data = pcl(esc('*r3U'), esc('*c5G'), withData('*c', 'W', pattern), esc('*c30a30b5g4P'));
  assert.deepEqual(await pixel(data, LEFT + 630, 630), [255, 0, 0]);
});

test('white pattern pixels are transparent on colored source pixels too (Color TRM 5-10)', async () => {
  const red = esc('*v6W') + String.fromCharCode(0, 3, 8, 8, 8, 8);
  const row = withData('*b', 'W', Uint8Array.of(...Array.from({ length: 60 }, () => [255, 0, 0]).flat()));
  const raster = [esc('*t600R'), esc('*r60S'), esc('*r1A'), ...Array(60).fill(row), esc('*rC')];
  // a pattern whose pixels are all white
  const pattern = withData('*c', 'W', Uint8Array.of(0, 0, 1, 0, 0, 8, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0));
  const data = pcl(esc('*c5G'), pattern, RECT, red, esc('*p300x300Y'), esc('*v0n0O'), esc('*c5G'), esc('*v4T'), ...raster);
  assert.deepEqual(await pixel(data, LEFT + 630, 630), [0, 0, 0]);
});

// ------------------------------------------------------------------ fonts and search

test('a Mac Roman cmap does not replace Unicode values (TrueType cmap)', () => {
  const f = TrueTypeFont.fromFile(LIBERATION);
  for (const ch of 'Äß€A') {
    const cp = ch.codePointAt(0);
    assert.equal(f.unicodeOfGlyph(f.glyphIndex(cp)), cp, ch);
  }
});

test('components of a composite glyph that share one character code are all kept', async () => {
  const f = TrueTypeFont.fromFile(LIBERATION);
  const gid = f.glyphIndex(0xc4);
  const parts = compositeComponents(LIBERATION, gid);
  assert.equal(parts.length, 2);
  const draw = async (codes) => {
    // one download per character: only the first one keeps its font header
    const fonts = codes.map((c, i) => {
      const font = trueTypeSoftFont(4, LIBERATION, { chars: { [c]: [...parts, gid][i] } });
      return i ? font.subarray(Buffer.from(font).indexOf(Buffer.from(bytes(cmd('*c', c, 'E'))))) : font;
    });
    return (await marks(...fonts, esc('(4X'), '\xc4'))[0];
  };
  assert.deepEqual(await draw([65535, 65535, 196]), await draw([201, 202, 196]));
});

test('Hangul and voiced kana are found (FR-070)', () => {
  for (const word of ['한글', 'パンダ', 'ガ', '東京', 'Straße']) {
    const pt = { text: word, runs: [{ text: word, start: 0, boxes: Array.from(word, (_, i) => [i, 0, i + 1, 1]) }] };
    assert.equal(searchPage(1, pt, queryWords(word)).length, 1, word);
  }
});

test('a continuation block after a deleted character does not stop the job (IG 11-7)', async () => {
  const font = softFont(5, {}, { 65: block(10, 20) });
  const cont = withData('(s', 'W', Uint8Array.of(4, 1, 255, 255));
  const m = await marks(font, esc('*c5d65e3F'), esc('*c65E'), cont, RECT);
  assert.equal(m.length, 1);
});

// ------------------------------------------------------------------ HP-GL/2

test('a window outside the picture frame draws nothing (TRM 19-18)', async () => {
  assert.equal((await glMarks('SP1;IW20000,20000,21000,21000;PA500,500;PD;PA30000,30000;PU;')).length, 0);
});

test('polygon mode: pen-up points belong to the polygon, PM1 starts a new one (TRM 21-36)', async () => {
  // a square with one pen-up side
  const square = 'SP1;PA1000,1000;PM0;PD;PA2000,1000;PU;PA2000,2000;PD;PA1000,2000;PA1000,1000;PM2;';
  const [fill] = await glMarks(`${square}FP;`);
  assert.deepEqual(plotterSize(fill), [1000, 1000]);
  const edges = await glMarks(`PW0.1;${square}EP;`);
  const length = edges.flatMap((m) => m.polys).length;
  const all = (await glMarks(`PW0.1;${square.replace('PU;', '')}EP;`)).flatMap((m) => m.polys).length;
  assert.ok(length < all, `${length} < ${all}`);
});

test('rectangles and wedges fill the polygon buffer (TRM 21-13)', async () => {
  const m = await glMarks('SP1;PA1000,1000;RA2000,2000;EP;');
  assert.equal(m.length, 2);
  // DF clears it
  assert.equal((await glMarks('SP1;PA1000,1000;RA2000,2000;DF;EP;')).length, 1);
});

test('three-point arcs with equal end points are circles, wedges are limited to 360° (TRM 20-8, 21-63)', async () => {
  const [circle] = await glMarks('SP1;PW0.01;PA1000,1000;PD;AT3000,1000,1000,1000;');
  assert.deepEqual(plotterSize(circle).map((v) => Math.round(v / 20) * 20), [2000, 2000]);
  const [over] = await glMarks('SP1;PA3000,3000;WG1000,0,500;');
  const [full] = await glMarks('SP1;PA3000,3000;WG1000,0,360;');
  assert.deepEqual(plotterSize(over), plotterSize(full));
});

test('PD without parameters leaves a dot (TRM 20-22)', async () => {
  assert.equal((await glMarks('SP1;PW1;PA1000,1000;PD;PU;')).length, 1);
});

test('a triangular join at a sharp turn stays near the line (TRM 22-17)', async () => {
  const [m] = await glMarks('SP1;PW1;LA2,3;PA1000,1000;PD;PA3000,1000,1000,1000.1;');
  assert.ok(plotterSize(m)[0] < 2300);
});

test('SO changes the font within a label (TRM 23-5)', async () => {
  const height = async (label) => {
    const [m] = await glMarks(`SP1;SD1,21,2,0,4,12,7,4148;AD1,21,2,0,4,36,7,4148;PA1000,3000;LB${label}\x03`);
    return plotterSize(m)[1];
  };
  assert.ok(await height('E\x0eE') > 2 * await height('EE'));
});

test('CR in a label returns to the carriage return point (TRM 23-19)', async () => {
  const left = async (gl) => (await glMarks(`SP1;PA3000,3000;${gl}`)).at(-1).bounds[0];
  assert.equal(Math.round(await left('LBAB\x03LB\rAB\x03')), Math.round(await left('LBAB\x03')));
});

test('FT 10 without a value keeps its type (TRM 22-9)', async () => {
  const [m] = await glMarks('SP1;FT10,50;FT1;FT10;PA1000,1000;RA2000,2000;');
  assert.equal(m.paint.density, 0.5);
});

// ------------------------------------------------------------------ PCL XL

test('direct colors stay direct when a palette is set (XL20 p. 89)', async () => {
  const data = xlSession((w) => w.beginPage().colorSpace('eRGB', { palette: [0, 0, 0, 0, 255, 0] }).source('pen', null)
    .source('brush', [255, 0, 0]).rect([500, 500, 700, 700]).endPage());
  assert.deepEqual(await pixel(data, 600, 600), [255, 0, 0]);
});

test('real PrimaryArray values are intensities from 0 to 1 (XL20 p. 87)', async () => {
  const m = await xlMarks((w) => w.colorSpace('eRGB').source('pen', null).attr('PrimaryArray', 'real32_array', [1, 0, 0])
    .attr('PrimaryDepth', 'ubyte', 'e8Bit').op('SetBrushSource').rect([500, 500, 700, 700]));
  assert.deepEqual(m[0].paint.color, [255, 0, 0]);
});

test('components downloaded with code 0xFFFF are all used (FDL §4.4.2)', async () => {
  const f = TrueTypeFont.fromFile(LIBERATION);
  const gid = f.glyphIndex(0xc4);
  const parts = compositeComponents(LIBERATION, gid);
  const draw = (list) => xlMarks((w) => {
    w.source('pen', null).source('brush', 0);
    w.font('TT', xlFontHeader({ scaling: 'truetype', segments: [gtSegment(LIBERATION)] }));
    w.chars('TT', [...list.map((g) => ({ code: 0xffff, data: trueTypeChar(LIBERATION, g) })), { code: 0xc4, data: trueTypeChar(LIBERATION, gid) }]);
    w.attr('CharSize', 'uint16', 300).attr('FontName', 'ubyte_array', 'TT').attr('SymbolSet', 'uint16', 590).op('SetFont');
    w.attr('Point', 'uint16_xy', [600, 900]).op('SetCursor').attr('TextData', 'ubyte_array', '\xc4').op('Text');
  });
  const [all] = await draw(parts);
  const [one] = await draw(parts.slice(0, 1));
  assert.notDeepEqual(all, one);
});

test('a stream calling itself twice ends at once (XL30 §2.1)', { timeout: 5000 }, async () => {
  const data = xlSession((w) => {
    const body = w.constructor && new w.constructor({ littleEndian: w.le });
    body.raw(') HP-PCL XL;3;0\n');
    for (let i = 0; i < 2; i++) body.attr('StreamName', 'ubyte_array', 'S').op('ExecStream');
    w.attr('StreamName', 'ubyte_array', 'S').op('BeginStream');
    const b = body.bytes();
    w.attr('StreamDataLength', 'uint32', b.length).op('ReadStream').data(b);
    w.op('EndStream').beginPage().attr('StreamName', 'ubyte_array', 'S').op('ExecStream').endPage();
  });
  assert.equal(await inspect(data, (j) => j.pages().length), 1);
});

test('SetCursor alone adds nothing to the path (XL20 §5.8)', async () => {
  const m = await xlMarks((w) => {
    w.source('brush', null).source('pen', 0).attr('PenWidth', 'uint16', 20).op('SetPenWidth').attr('LineCapStyle', 'ubyte', 'eRoundCap').op('SetLineCap');
    w.op('NewPath').attr('Point', 'uint16_xy', [3000, 3000]).op('SetCursor');
    w.attr('Point', 'uint16_xy', [600, 600]).op('SetCursor').attr('EndPoint', 'uint16_xy', [900, 600]).op('LinePath').op('PaintPath');
  });
  assert.equal(m.length, 1);
  assert.ok(m[0].bounds[2] < 1000);
});

test('an undefined downloaded character still advances by its spacing (XL20 §6.12)', async () => {
  const f = TrueTypeFont.fromFile(LIBERATION);
  const width = async (string) => {
    const [m] = await xlMarks((w) => {
      w.source('pen', null).source('brush', 0);
      w.font('TT', xlFontHeader({ scaling: 'truetype', segments: [gtSegment(LIBERATION)] }));
      w.chars('TT', [{ code: 65, data: trueTypeChar(LIBERATION, f.glyphIndex(65)) }]);
      w.attr('CharSize', 'uint16', 100).attr('FontName', 'ubyte_array', 'TT').attr('SymbolSet', 'uint16', 590).op('SetFont');
      w.attr('Point', 'uint16_xy', [600, 900]).op('SetCursor');
      w.attr('TextData', 'ubyte_array', string).attr('XSpacingData', 'ubyte_array', Array(string.length).fill(80)).op('Text');
    });
    return m.bounds[2] - m.bounds[0];
  };
  assert.equal(Math.round(await width('A A') - await width('AA')), 80);
});

test('an arc on an empty path starts at the arc (XL20 §6.8)', async () => {
  const m = await xlMarks((w) => w.source('brush', null).source('pen', 0).op('NewPath').attr('BoundingBox', 'uint16_box', [2000, 2000, 3000, 3000])
    .attr('StartPoint', 'uint16_xy', [3000, 2500]).attr('EndPoint', 'uint16_xy', [2500, 2000]).op('ArcPath').op('PaintPath'));
  for (const p of m) assert.ok(p.bounds[0] > 1900 && p.bounds[1] > 1900, String(p.bounds));
});

test('OpenDataSource on a page changes the byte order of its data (XL20 §4.3)', async () => {
  const line = (org, b) => xlMarks((w) => {
    w.op('CloseDataSource').attr('SourceType', 'ubyte', 0).attr('DataOrg', 'ubyte', org).op('OpenDataSource');
    w.source('brush', null).source('pen', 0).op('NewPath').attr('Point', 'uint16_xy', [600, 600]).op('SetCursor');
    w.attr('NumberOfPoints', 'uint16', 1).attr('PointType', 'ubyte', 'eSint16').op('LinePath').data(b).op('PaintPath');
  });
  const [le] = await line(1, [0xe8, 3, 0x58, 2]);
  const [be] = await line(0, [3, 0xe8, 2, 0x58]);
  assert.deepEqual(be.bounds, le.bounds);
});

test('bitmap fonts use both resolutions of the BR segment (XL20 App. L)', async () => {
  const size = async (x, y) => {
    const br = brSegment(300);
    br.data = Uint8Array.of(x >> 8, x & 255, y >> 8, y & 255);
    const [m] = await xlMarks((w) => {
      w.source('pen', null).source('brush', 0).font('BM', xlFontHeader({ scaling: 'bitmap', segments: [br] }));
      w.chars('BM', [{ code: 65, data: bitmapChar({ left: 0, top: 16, width: 16, height: 16, rows: block(16, 16).rows }) }]);
      w.attr('CharSize', 'uint16', 100).attr('FontName', 'ubyte_array', 'BM').attr('SymbolSet', 'uint16', 590).op('SetFont');
      w.attr('Point', 'uint16_xy', [600, 900]).op('SetCursor').attr('TextData', 'ubyte_array', 'A').op('Text');
    });
    return m;
  };
  assert.notDeepEqual(await size(600, 300), await size(300, 300));
});

test('a second session does not take the paper of the first (XL20 p. 54)', async () => {
  const data = xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper', orientation: 'eLandscapeOrientation' }).rect([500, 500, 700, 700]).endPage();
    w.op('CloseDataSource').op('EndSession').beginSession().openDataSource();
    w.attr('SimplexPageMode', 'ubyte', 'eSimplexFrontSide').op('BeginPage').rect([500, 500, 700, 700]).endPage();
  });
  await inspect(data, (j) => {
    const [a, b] = j.pages();
    assert.notEqual(a.orientation, b.orientation);
  });
});

// ------------------------------------------------------------------ PJL and job

test('EOJ after a job without ENTER LANGUAGE keeps its settings (PJL TRM p. 6-9)', async () => {
  const data = bytes(UEL, pjl('SET COPIES=3'), pjl('SET RESOLUTION=600'), esc('E'), 'A', '\f', esc('E'), UEL, pjl('EOJ'), pjl('RESET'), UEL);
  await inspect(data, (j) => {
    const { settings } = j.summary();
    assert.deepEqual([settings.copies, settings.resolution], [3, 600]);
  });
  const s = new PjlState();
  s.add('@PJL SET COPIES=2', 0);
  s.begin(20);
  s.add('@PJL SET COPIES=5', 50);
  s.begin(70);
  assert.deepEqual([pjlSettingsAt(s, 30).copies, pjlSettingsAt(s, 80).copies], [2, 5]);
});

test('a quoted printer language is recognized', () => {
  const lang = (l) => detectLanguage(bytes(UEL, `@PJL ENTER LANGUAGE="${l}"\r\n`)).language;
  assert.equal(lang('PCLXL'), 'pclxl');
  assert.equal(lang('PCL'), 'pcl5');
  assert.equal(lang('POSTSCRIPT'), 'postscript');
});

test('a sheet ends at a reset, a new language and another paper source (IG 6-2, 7-8)', async () => {
  const D = esc('&l1S');
  const sheets = (...parts) => inspect(bytes(esc('E'), D, 'A', ...parts, 'B', '\f', esc('E')), (j) => [j.pages().length, j.sheets().length]);
  assert.deepEqual(await sheets('\f'), [2, 1]);
  assert.deepEqual(await sheets('\f', esc('E'), D), [2, 2]);
  assert.deepEqual(await sheets(esc('E'), D), [2, 2]);
  assert.deepEqual(await sheets('\f', UEL, D), [2, 2]);
  assert.deepEqual(await sheets('\f', esc('&l4H')), [2, 2]);
  const mixed = bytes(UEL, pjl('SET DUPLEX=ON'), pjl('ENTER LANGUAGE=PCL'), esc('E'), 'A', '\f',
    xlSession((w) => w.attr('MediaSize', 'ubyte', 'eLetterPaper').op('BeginPage').rect([500, 500, 700, 700]).endPage()));
  assert.equal(await inspect(mixed, (j) => j.sheets().length), 2);
});

test('font headers are decoded from the whole block', async () => {
  const font = trueTypeSoftFont(4, LIBERATION, { symbolSet: 277, chars: { 65: 36 } });
  await inspect(pcl(font, esc('(4X'), 'A'), async (j) => {
    const { rows } = await j.findCommands({ name: ')s' });
    const d = await j.commandDetail(rows[0]);
    assert.ok(d.view.length > 4096);
    assert.equal(d.fields.find((f) => f.name === 'Problem'), undefined);
    assert.match(d.fields.find((f) => f.name === 'Segments').value, /GT \(\d+ bytes\)/);
    assert.equal(d.bytes.length, 4096);
  });
});

test('commands in a macro link to its start, not to a call inside (IG 18-2)', async () => {
  const data = pcl(macro(1, 'A'), macro(2, esc('&f1y2X'), esc('*p10X')), esc('&f2y3X'));
  await inspect(data, async (j) => {
    const rows = (await j.commands(0, j.commandCount())).filter((c) => /\*p10X/.test(c.text)).map((c) => c.row);
    const d = await j.commandDetail(rows[0]);
    const link = d.links.find((l) => l.label === 'Start of macro definition');
    assert.match((await j.commands(link.row, 1))[0].text, /0X$/);
  });
});

test('of several soft fonts with one name, one with an unknown symbol set is asked for its code page (FR-071)', async () => {
  const glyphs = Object.fromEntries([0xc1, 0xc2, 0xc3].map((c) => [c, block(10, 20)]));
  const data = pcl(softFont(1, { name: 'SAME' }, glyphs), softFont(2, { name: 'SAME', symbolSet: 1000 * 32 + 26 }, glyphs), esc('(2X'), '\xc1\xc2\xc3');
  const choice = await inspect(data, (j) => j.encodings());
  assert.ok(choice.find((c) => c.font === 'SAME').codePage);
});

test('lists made while a job is indexed are made again when it is complete', async () => {
  await inspect(pcl('A'), (j) => {
    j.state = 'indexing';
    const early = j.outline();
    assert.notEqual(j.outline(), early);
    j.state = 'ready';
    assert.equal(j.outline(), j.outline());
  });
});

test('a label size with a height of 0 keeps the pen position finite (SI, SR)', async () => {
  for (const font of ['', 'SD1,21,2,1,4,12,7,4148;']) {
    for (const size of ['SI1,0;', 'SI0,0;', 'SR1,0;', 'SR0,0;']) {
      const found = await glMarks(`SP1;${font}PA3000,5000;${size}LBAB\x03PD;PR500,0;PU;`);
      assert.equal(found.length, 1, `${font}${size} draws the line only`);
      assert.ok(found[0].bounds.every(Number.isFinite), `${font}${size}`);
    }
  }
  // the width still moves the pen
  const x = async (size) => (await glMarks(`SP1;PA3000,5000;${size}LBAB\x03PD;PR500,0;PU;`)).at(-1).bounds[0];
  assert.ok(Math.abs((await x('SI.5,0;')) - (await x('SI.5,1;'))) < 0.01);
});

test('LO 11-19 are offset by 0.25 of the point size, by a third for the Stick font (TRM 23-62)', async () => {
  const start = async (font, lo) => (await glMarks(`SP1;${font}PA3000,5000;LO${lo};LBH\x03`))[0].bounds;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);
  for (const [font, part] of [['SD1,21,2,1,4,36,7,4148;', 0.25], ['SD1,21,2,0,3,4,4,36;', 1 / 3]]) {
    const offset = (36 / 72) * 600 * part;
    const [at1, at11, at8, at18, at9, at19] = await Promise.all([1, 11, 8, 18, 9, 19].map((lo) => start(font, lo)));
    near(at11[0] - at1[0], offset);
    near(at1[1] - at11[1], offset);
    near(at18[0] - at8[0], -offset);
    near(at18[1], at8[1]);
    near(at19[0] - at9[0], -offset);
    near(at19[1] - at9[1], offset);
  }
});
