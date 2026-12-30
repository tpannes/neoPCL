/**
 * Regressions found by comparing version 1.0.3 with the HP manuals: monochrome print mode, fonts
 * deleted or copied on the page, palettes of macros, cursor and value limits of PCL 5 (IG 5, 7, 9,
 * 10, 12, 14-16, Color TRM), pens, labels and polygons of HP-GL/2, resources defined in streams,
 * passthrough, patterns and pens of PCL XL (XL20, XL30), and fonts, text and PJL settings.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openJob, fromBytes, setFontLoader } from '../../src/lib/index.js';
import { unicodeTable } from '../../src/lib/fonts/symbol-sets.js';
import { ScalableTextFont } from '../../src/lib/fonts/text-font.js';
import { buildPageText } from '../../src/lib/text/text-runs.js';
import { chooseEncodings } from '../../src/lib/text/encoding.js';
import { queryWords, searchPage } from '../../src/lib/text/search.js';
import { bytes, esc, pjl, UEL, macro, softFont, block, trueTypeSoftFont, assetFont, withData } from '../helpers/pcl-builder.js';
import { brSegment, fontHeader, xlHeader, xlSession, XlWriter } from '../helpers/pxl-builder.js';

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
 * Marks of page 1 of an HP-GL/2 drawing.
 * @param {string} data Instructions.
 * @param {string} [before] PCL before them.
 * @returns {Promise<object[]>} Marks.
 */
const glMarks = (data, before = '') => marks(before, esc('%0B'), data, esc('%0A'));

/**
 * Box of a mark in dots.
 * @param {object} m Mark.
 * @returns {number[]} [x0, y0, x1, y1] of a path, else [x, y, width, height].
 */
const boxOf = (m) => (m.bounds ? [...m.bounds] : [m.x, m.y, m.w ?? m.width, m.h ?? m.height]).map(Math.round);

/**
 * Colors of marks.
 * @param {object[]} ms Marks.
 * @returns {number[][]} Colors.
 */
const colors = (ms) => ms.map((m) => m.paint.color);

/**
 * Bitmap font with ID 10, typeface 999, whose A and B are blocks.
 * @param {number} size Block size in dots.
 * @returns {Uint8Array} Download.
 */
const blockFont = (size) => softFont(10, { typeface: 999, symbolSet: 277 }, { 65: { ...block(size, size), deltaX: 160 }, 66: { ...block(size, size), deltaX: 160 } });
/** Selects that font by its characteristics. */
const BY_CHARACTERISTICS = esc('(8U') + esc('(s1p12v0s0b999T');

/**
 * Font ID and width of the characters among marks.
 * @param {object[]} ms Marks.
 * @returns {number[][]} [font ID, width] (no ID: −1).
 */
const glyphs = (ms) => ms.filter((m) => m.t === 'glyph').map((m) => [m.fontId, m.g.width]);

/**
 * TrueType font with ID 4 that has an A at the codes 0x10, 0x41 and 0xA4.
 * @param {number} symbolSet Symbol set of the header.
 * @param {number} type Symbol set type of the header.
 * @returns {Uint8Array} Download.
 */
function ttFont(symbolSet, type) {
  const f = trueTypeSoftFont(4, LIBERATION, { symbolSet, typeface: 999, chars: { 0x10: 36, 0x41: 36, 0xa4: 36 } });
  f[f.indexOf(0x57) + 4] = type;
  return f;
}

/**
 * Page 1 of a PCL XL job with one page: its marks and the job's messages.
 * @param {(w: XlWriter) => void} draw Writes the page.
 * @returns {Promise<{marks: object[], messages: string[], details: object, fonts: object}>} Result.
 */
const xlPage = (draw) => inspect(xlSession((w) => {
  w.beginPage();
  draw(w);
  w.endPage();
}), async (j) => ({ marks: (await j.displayList(1)).marks, messages: j.diagnostics().map((d) => d.message), details: j.pageDetails(1), fonts: j.fonts() }));

/**
 * Defines a stream and runs it.
 * @param {XlWriter} w Writer.
 * @param {(s: XlWriter) => void} fill Writes the stream.
 * @param {number} [times] Number of runs.
 * @returns {XlWriter} The writer.
 */
function stream(w, fill, times = 1) {
  const s = new XlWriter({});
  fill(s);
  const data = bytes(xlHeader({}), s.bytes());
  w.attr('StreamName', 'ubyte_array', 'S').op('BeginStream').attr('StreamDataLength', 'uint32', data.length).op('ReadStream').data(data, data.length > 255).op('EndStream');
  for (let i = 0; i < times; i++) w.attr('StreamName', 'ubyte_array', 'S').op('ExecStream');
  return w;
}

/**
 * Defines a 2 × 2 raster pattern with ID 5: a color and white in a chequerboard.
 * @param {XlWriter} w Writer (RGB color space).
 * @param {number[]} color Color.
 * @param {string} [persistence] Persistence.
 * @returns {void}
 */
function pattern(w, color, persistence = 'ePagePattern') {
  w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit').attr('SourceWidth', 'uint16', 2).attr('SourceHeight', 'uint16', 2)
    .attr('DestinationSize', 'uint16_xy', [2, 2]).attr('PatternDefineID', 'sint16', 5).attr('PatternPersistence', 'ubyte', persistence).op('BeginRastPattern');
  w.attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 2).attr('CompressMode', 'ubyte', 'eNoCompression').op('ReadRastPattern')
    .data(Uint8Array.of(...color, 255, 255, 255, 0, 0, 255, 255, 255, ...color, 0, 0)).op('EndRastPattern');
}

/**
 * Paints a square with the pattern.
 * @param {XlWriter} w Writer.
 * @returns {void}
 */
const paintPattern = (w) => {
  w.attr('PatternSelectID', 'sint16', 5).op('SetBrushSource').rect([600, 600, 900, 900]);
};

/** Header of a PCL XL bitmap font of 600 dpi with symbol set 19U. */
const OWN_FONT = fontHeader({ scaling: 'bitmap', symbolSet: 629, segments: [brSegment(600)] });

// ---------------------------------------------------------------- PCL 5

test('Esc&b1M ends a page with marks and prints in gray equivalents (Color TRM 4-18, IG 14-51)', async () => {
  const raster = [esc('*v6W'), Uint8Array.of(0, 3, 24, 8, 8, 8), esc('*r1s1T'), esc('*r1A'), withData('*b', 'W', Uint8Array.of(0, 255, 0)), esc('*rC')];
  await inspect(pcl(esc('*r3U'), 'A', esc('&b1M'), esc('*v1S'), RECT, esc('%0B'), 'SP2;PA1000,1000;PD3000,1000;', esc('%0A'), ...raster), async (j) => {
    assert.equal(j.pages().length, 2);
    const { marks: ms } = await j.displayList(2);
    assert.deepEqual(colors(ms.slice(0, 2)), [[76, 76, 76], [150, 150, 150]]);
    assert.deepEqual([...ms[2].data.slice(0, 3)], [150, 150, 150]);
  });
  // no marks yet, the value in force and other values leave the page
  for (const [job, pages] of [[[esc('&b1M'), 'A'], 1], [['A', esc('&b0M'), 'B'], 1], [['A', esc('&b2M'), 'B'], 1]]) {
    assert.equal(await inspect(pcl(...job), (j) => j.pages().length), pages);
  }
  assert.deepEqual(colors(await marks(esc('&b1M'), esc('&b0M'), esc('*r3U'), esc('*v1S'), RECT)), [[255, 0, 0]]);
});

test('a font deleted or downloaded anew on the page changes the font chosen by characteristics (IG 10-4, 10-39)', async () => {
  assert.deepEqual(glyphs(await marks(blockFont(10), BY_CHARACTERISTICS, 'A', blockFont(30), 'B')), [[10, 10], [10, 30]]);
  const [a, b] = glyphs(await marks(blockFont(10), BY_CHARACTERISTICS, 'A', esc('*c10d2F'), 'B'));
  assert.deepEqual(a, [10, 10]);
  assert.equal(b[0], -1);
});

test('palettes stored by a called macro stay after it (Color TRM 3-4, 3-8)', async () => {
  const body = macro(5, esc('*r3U'), esc('*p0P'));
  assert.deepEqual(colors(await marks(body, esc('&f5y3X'), esc('*p1P'), esc('*v1S'), RECT)), [[255, 0, 0]]);
  // a palette selected by the macro goes back to the store, the caller's is active again
  const select = [esc('&p1i6C'), macro(6, esc('&p1S'), esc('*r3U')), esc('&f6y3X')];
  assert.deepEqual(colors(await marks(...select, esc('*v1S'), RECT, esc('&p1S'), esc('*v1S'), RECT)), [[0, 0, 0], [255, 0, 0]]);
});

test('font control 6 copies the current font (IG 10-39)', async () => {
  const after = (x) => inspect(bytes(esc('E'), blockFont(10), esc('*c10d5F'), esc('(10X'), x, esc('E'), esc('(10X'), 'A\f'), async (j) => glyphs((await j.displayList(1)).marks));
  // the same ID: nothing happens, the font stays permanent
  assert.deepEqual(await after(esc('*c10d6F')), [[10, 10]]);
  // a font chosen by characteristics
  assert.deepEqual(glyphs(await marks(blockFont(10), BY_CHARACTERISTICS, esc('*c11d6F'), esc('(11X'), 'A')), [[11, 10]]);
  // the copy keeps a character deleted in the font
  assert.deepEqual(glyphs(await marks(blockFont(10), esc('(10X'), esc('*c11d6F'), esc('*c10d65e3F'), esc('(11X'), 'A')), [[11, 10]]);
});

test('backspace and horizontal tab outside the margins go to the edge of the page (IG 5-4, 5-5)', async () => {
  const fixed = esc('(s0p10h0s3b4099T');
  const [bs] = await marks(fixed, esc('&a10L'), esc('&a5C'), '\b', RECT);
  assert.equal(boxOf(bs)[0], LEFT + 240);
  const [ht] = await marks(fixed, esc('&a40M'), esc('&a78C'), '\t\t', esc('&a-20H'), RECT);
  const [edge] = await marks(fixed, esc('&a78C'), '\t\t', esc('&a-20H'), RECT);
  assert.deepEqual(boxOf(ht), boxOf(edge));
});

test('the sign of a data length is ignored where the manual says so (IG 5-14, 14-44 to 14-50)', async () => {
  for (const c of ['&p', '*m', '*l', '*i']) {
    const t = await inspect(pcl(esc(`${c}-4W`), '\0\0\0A', 'Z'), async (j) => (await j.pageText(1)).text);
    assert.equal(t, 'Z', c);
  }
});

test('shading outside 1 to 100 percent does not exist (IG 16-16)', async () => {
  for (const v of [0, 200]) assert.equal((await marks(esc(`*c30a30b${v}g2P`))).length, 0, `${v}`);
  assert.equal((await marks(esc('*c30a30b50g2P'))).length, 1);
  assert.deepEqual((await marks(esc('*c0G'), esc('*v2T'), 'A')).map((m) => m.paint.density), [1]);
});

test('raster resolution after a CRD format 6 block sets both directions (IG 15-2)', async () => {
  const crd = withData('*g', 'W', Uint8Array.of(6, 31, 0, 1, 2, 88, 2, 88, 9, 0, 0, 1));
  const row = withData('*b', 'W', new Uint8Array(90).fill(90));
  const [m] = await marks(crd, esc('*t300R'), esc('*r30s30T'), esc('*r1A'), row, row, esc('*rC'));
  assert.deepEqual([m.fx, m.fy], [2, 2]);
});

test('line spacing beyond the page and other print directions are ignored (TRM 5-22, IG 7-12)', async () => {
  const [plain] = await marks('\n', RECT);
  assert.deepEqual(boxOf((await marks(esc('&l9999C'), '\n', RECT))[0]), boxOf(plain));
  const [upright] = await marks(RECT);
  for (const v of [450, -90]) assert.deepEqual(boxOf((await marks(esc(`&a${v}P`), RECT))[0]), boxOf(upright), `${v}`);
});

// ---------------------------------------------------------------- HP-GL/2

test('AT through three points on a line uses plotter units with any scaling (TRM 20-16)', async () => {
  const size = async (g) => (await glMarks(`IN;SP1;PW0;${g}`)).map(boxOf);
  const scaled = await size('SC0,1,0,10000;PA0.5,100;PD;AT0.5,50,0.5,200;');
  assert.equal(scaled.length, 2);
  // both lines run to the edges of the frame
  assert.ok(Math.min(...scaled.map((b) => b[1])) <= 300);
  assert.ok(Math.max(...scaled.map((b) => b[3])) >= 6700);
});

test('NP, PC and CR change a palette only after IN or BP (IG 14-29, 17-16)', async () => {
  const draw = 'PA0,0;PD1000,0;';
  assert.deepEqual(colors(await glMarks(`PC1,0,0,255;SP1;${draw}`, esc('*r3U'))), [[255, 0, 0]]);
  assert.deepEqual(colors(await glMarks(`PC2,0,0,255;SP2;${draw}`)), [[0, 0, 0]]);
  for (const op of ['IN;', 'BP;']) assert.deepEqual(colors(await glMarks(`${op}PC2,0,0,255;SP2;${draw}`)), [[0, 0, 255]], op);
  // a job that programs no pen stays black
  for (const op of ['IN;', 'BP;']) assert.deepEqual(colors(await glMarks(`${op}SP2;${draw}`)), [[0, 0, 0]], op);
});

test('characters have no edge with SB1 (TRM 23-20, 23-67)', async () => {
  const font = 'SD1,277,2,1,4,24,7,16602;';
  const label = (sb) => glMarks(`IN;SP1;${font}${sb}CF1,2;PA2000,2000;LBI\x03`);
  const plain = await glMarks(`IN;SP1;${font}SB1;PA2000,2000;LBI\x03`);
  assert.deepEqual((await label('SB1;')).map(boxOf), plain.map(boxOf));
  assert.notDeepEqual((await label('SB0;')).map(boxOf), plain.map(boxOf));
});

test('closing a subpolygon moves the pen to its first point (TRM 21-14, 21-35)', async () => {
  const box = async (g) => boxOf((await glMarks(`IN;SP1;PW0;PA1000,1000;PM0;PD3000,1000,3000,3000;${g}`)).at(-1));
  assert.deepEqual(await box('PM2;PR;PD0,500;'), boxOf((await glMarks('IN;SP1;PW0;PA1000,1000;PR;PD0,500;'))[0]));
  // a circle closes the open subpolygon first
  assert.deepEqual(await box('CI200;PM2;PM0;PM2;CI200;'), boxOf((await glMarks('IN;SP1;PW0;PA1000,1000;CI200;'))[0]));
});

test('NP removes the widths of pens that are gone and wraps the selected one (Color TRM 7-17)', async () => {
  const line = 'PA1000,1000;PD3000,1000;';
  assert.deepEqual((await glMarks(`IN;NP8;PW2,6;NP4;NP8;SP6;${line}`)).map(boxOf), (await glMarks(`IN;NP8;SP6;${line}`)).map(boxOf));
  assert.deepEqual(colors(await glMarks(`IN;NP8;SP6;NP4;NP8;${line}`)), colors(await glMarks(`IN;NP8;SP3;${line}`)));
});

test('a circle with a negative radius starts at 180 degrees (TRM 20-28)', async () => {
  const first = async (r) => [...(await glMarks(`IN;SP1;PW0;PA3000,3000;CI${r},120;`))[0].bounds];
  const [a, b] = [await first(500), await first(-500)];
  assert.ok(a[0] > b[0] + 100, `${a[0]} ${b[0]}`);
});

// ---------------------------------------------------------------- PCL XL

test('streams define raster patterns (XL20 5.11)', async () => {
  const r = await xlPage((w) => stream(w, (s) => {
    s.colorSpace('eRGB');
    pattern(s, [255, 0, 0]);
    paintPattern(s);
    // the same ID anew: each square has its own pattern
    pattern(s, [0, 0, 255]);
    paintPattern(s);
  }, 2));
  assert.deepEqual(r.messages, []);
  const fills = r.marks.filter((m) => m.paint.texels).map((m) => [...m.paint.texels.rgb.slice(0, 3)]);
  assert.deepEqual(fills, [[255, 0, 0], [0, 0, 255], [255, 0, 0], [0, 0, 255]]);
});

test('streams download and remove fonts (XL20 5.11)', async () => {
  const select = (w) => w.attr('FontName', 'ubyte_array', 'Own').attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 629).op('SetFont');
  const font = (s) => select(s.font('Own', OWN_FONT));
  assert.deepEqual((await xlPage((w) => stream(w, font))).messages, []);
  // the page has the font after the stream, until a stream removes it
  assert.deepEqual((await xlPage((w) => select(stream(w, font)))).messages, []);
  const gone = await xlPage((w) => stream(w, (s) => select(font(s).attr('FontName', 'ubyte_array', 'Own').op('RemoveFont'))));
  assert.ok(gone.messages.some((m) => m.startsWith('The printer font Own is not in the job')));
});

test('a temporary pattern of a stream ends with the graphics state that defined it (XL20 pp. 184-185)', async () => {
  const r = await xlPage((w) => stream(w, (s) => {
    s.colorSpace('eRGB').op('PushGS');
    pattern(s, [255, 0, 0], 'eTempPattern');
    paintPattern(s);
    s.op('PopGS');
    paintPattern(s);
  }));
  // the second selection finds no pattern and paints black
  const fills = r.marks.filter((m) => m.rule && m.bounds[2] === 900);
  assert.deepEqual(fills.map((m) => !!m.paint.texels), [true, false]);
  assert.deepEqual(fills[1].paint.color, [0, 0, 0]);
});

test('PassThrough without a PCL XL cursor starts at the top of the text area (XL30 2.2.2)', async () => {
  const { marks: ms } = await xlPage((w) => w.op('PassThrough').data('A\r\n').attr('PenWidth', 'uint16', 1).op('SetPenWidth').op('PassThrough').data('A'));
  assert.equal(ms.length, 2);
  assert.deepEqual([ms[1].x, ms[1].y], [ms[0].x, ms[0].y]);
  // blocks without another operator between them are one stream
  const { marks: joined } = await xlPage((w) => w.op('PassThrough').data('A\r\n').op('PassThrough').data('A'));
  assert.ok(joined[1].y > joined[0].y);
});

test('text in a PCL 5 font keeps codes of two bytes (XL20 p. 197, XL30 2.3)', async () => {
  const { marks: ms } = await xlPage((w) => {
    w.attr('PCLSelectFont', 'ubyte_array', `${esc('(18N')}${esc('(s1p12v0s0b16602T')}`).op('SetFont');
    w.attr('Point', 'sint16_xy', [600, 600]).op('SetCursor').attr('TextData', 'uint16_array', [0x41, 0x20ac]).attr('XSpacingData', 'uint16_array', [100, 100]).op('Text');
  });
  assert.deepEqual(ms.filter((m) => m.t === 'glyph').map((m) => m.code), [0x41, 0x20ac]);
});

test('the white pixels of a transparent pattern show the page at any zoom (XL20 pp. 126-128)', async () => {
  const color = (mode, dpi) => inspect(xlSession((w) => {
    w.beginPage();
    w.colorSpace('eRGB').source('brush', [0, 255, 0]).rect([500, 500, 1200, 1200]);
    pattern(w, [255, 0, 0]);
    w.attr('TxMode', 'ubyte', mode).op('SetPatternTxMode');
    paintPattern(w);
    w.endPage();
  }), async (j) => {
    const r = await j.renderPage(1, { dpi });
    const k = Math.round((750 * dpi) / 600);
    return [...r.pixels.slice((k * r.width + k) * 4, (k * r.width + k) * 4 + 3)];
  });
  assert.deepEqual(await color('eOpaque', 72), [255, 128, 128]);
  for (const v of (await color('eTransparent', 72)).slice(0, 2)) assert.ok(Math.abs(v - 128) <= 1, `${v}`);
});

test('a pen of width 0 is one dot with any page scale (XL20 p. 112)', async () => {
  const { marks: ms } = await xlPage((w) => {
    w.attr('PageScale', 'real32_xy', [10, 1]).op('SetPageScale').attr('PenWidth', 'uint16', 0).op('SetPenWidth');
    for (const [p, q] of [[[60, 600], [60, 900]], [[60, 1200], [90, 1200]]]) {
      w.op('NewPath').attr('Point', 'sint16_xy', p).op('SetCursor').attr('EndPoint', 'sint16_xy', q).op('LinePath').op('PaintPath');
    }
  });
  const [v, h] = ms.map((m) => m.bounds);
  assert.ok(Math.abs(v[2] - v[0] - 1) < 0.01, `${v}`);
  assert.ok(Math.abs(h[3] - h[1] - 1) < 0.01, `${h}`);
});

// ---------------------------------------------------------------- fonts, text, PJL

test('bound TrueType fonts print and decode by their own symbol set and type (IG 10-11)', async () => {
  const read = (font, select, codes) => inspect(pcl(font, select, codes), async (j) => [(await j.pageText(1)).text, (await j.displayList(1)).marks.filter((m) => m.t === 'glyph').length]);
  assert.deepEqual(await read(ttFont(341, 2), esc('(4X'), '\x10'), ['►', 1]);
  assert.deepEqual(await read(ttFont(277, 0), esc('(4X'), '\xa4'), ['', 0]);
  assert.deepEqual(await read(ttFont(277, 1), esc('(4X'), 'A'), ['A', 1]);
});

test('an unbound font chosen by its ID keeps the symbol set selected before (IG 12-3)', async () => {
  await inspect(pcl(ttFont(56, 11), esc('(19U'), esc('(4X'), 'A'), async (j) => {
    assert.equal((await j.pageText(1)).text, 'A');
    assert.equal((await j.encodings())[0].symbolSet, '19U');
    assert.ok(!j.diagnostics().some((d) => d.code === 'unsupportedSymbolSet'));
  });
});

test('characters beyond U+FFFF print and can be found (IG 5-17, text parsing method 83)', () => {
  const unicode = unicodeTable(590);
  const ttf = { unitsPerEm: 1000, advance: () => 500, glyphIndex: (cp) => (cp === 0x20bb7 ? 7 : 0) };
  const f = new ScalableTextFont({ ttf, source: 'user', id: null, fixed: false, height: 12, pitch: 10, unicode, dpi: 600, U: 7200 });
  assert.equal(f.gid(0x20bb7, 0), 7);
  const at = (code, i) => ({ f: 0, code, lx: i * 100, ly: 0, adv: 100, h: 100, box: [i * 100, 0, i * 100 + 100, 100] });
  const page = buildPageText([0x20bb7, 0x91ce, 0x5bb6].map(at), [{ name: 'F', unicode }], () => ({ codePage: null }));
  assert.equal(page.text, '𠮷野家');
  assert.deepEqual(page.runs[0].boxes.map((b) => b[0]), [0, 0, 100, 200]);
  const [hit] = searchPage(1, page, queryWords('野家'));
  assert.deepEqual(hit.bounds, [100, 0, 200, 100]);
});

test('page details describe fonts downloaded to PCL XL', async () => {
  const { details, fonts } = await xlPage((w) => {
    w.font('Own', OWN_FONT);
    for (const name of ['Own', 'Courier']) w.attr('FontName', 'ubyte_array', name).attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 629).op('SetFont');
  });
  const own = details.fonts.find((f) => f.id === 'Own');
  assert.equal(own.symbolSet, '19U');
  assert.equal(own.resolution, 600);
  assert.equal(own.format, fonts.soft[0].format);
  // a printer font is not listed as a font the job should have downloaded
  assert.deepEqual([details.fonts.length, details.printerFonts.map((f) => f.typeface)], [1, ['Courier']]);
});

test('a font decoded by its character map says so', () => {
  const [c] = chooseEncodings([{ name: 'F', symbolSet: null, unicode: new Uint16Array(4), cmap: true }], null, new Map());
  assert.deepEqual([c.reason, c.symbolSet, c.codePage], ['cmap', null, null]);
});

test('fonts name the printer font whose user font draws a row', async () => {
  const data = bytes(esc('E'), esc('(s1p12v0s3b16602T'), 'A\f');
  await inspect(data, async (j) => {
    await j.setUserFonts([{ typeface: 16602, bold: false, italic: false, bytes: LIBERATION, fileName: 'Regular.ttf' }]);
    const [r] = j.fonts().requested;
    assert.equal(r.bold, true);
    assert.deepEqual(r.substitute.target, { typeface: 16602, bold: false, italic: false });
  });
});

test('data after EOJ leaves the settings of the job (PJL TRM 6-9)', async () => {
  const settings = (after) => inspect(bytes(UEL, pjl('JOB'), pjl('SET DUPLEX=ON'), pjl('SET COPIES=3'), pjl('ENTER LANGUAGE=PCL'), esc('E'), 'A\f', esc('E'), UEL, pjl('EOJ'), after, UEL), (j) => j.summary().settings);
  for (const after of ['', esc('E')]) {
    const s = await settings(after);
    assert.deepEqual([s.copies, s.duplex], [3, 'long']);
  }
});
