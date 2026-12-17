/**
 * Regressions found by comparing version 1.0.4 with the HP manuals: font widths measured before
 * the substitutes are loaded and after user fonts change, blank raster rows with a raster
 * operation, IDs of printer fonts, the HMI of a font downloaded again, underlines in another
 * print direction, copies of TrueType fonts and bound fonts (IG 5, 7, 10, 11, 13), palettes
 * shared by PCL and HP-GL/2 (Color TRM), font selection, the cursor after closed figures,
 * vertical text and streams of PCL XL (XL20, XL30), search in rotated text and repeated CJK
 * characters, and the command inspector.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openJob, fromBytes, setFontLoader } from '../../src/lib/index.js';
import { Job } from '../../src/lib/job.js';
import { buildIndex } from '../../src/lib/pcl/index-builder.js';
import { SoftFont } from '../../src/lib/fonts/soft-font.js';
import { queryWords, searchPage } from '../../src/lib/text/search.js';
import { bytes, esc, softFont, block, trueTypeSoftFont, assetFont, withData } from '../helpers/pcl-builder.js';
import { xlJob, xlSession, XlWriter } from '../helpers/pxl-builder.js';

/** Loads the bundled substitutes; setting the loader again forgets the fonts loaded before. */
const loadFonts = () => setFontLoader((file) => readFile(new URL(`../../assets/fonts/${file}`, import.meta.url)));
loadFonts();

/** Cursor one inch in (300, 300 units = 600, 600 dots). */
const POS = esc('*p300x300Y');
/** No top margin, cursor one inch in. */
const SETUP = [esc('E'), esc('&l0E'), POS];
/** Rectangle of 60 × 60 dots at the cursor. */
const RECT = esc('*c30a30b0P');
/** Proportional printer font (CG Times). */
const SANS = esc('(s1p12v0s0b4101T');
/** Fixed pitch printer font (Courier). */
const MONO = esc('(s0p10h12v0s0b3T');
/** Two lines of a one-inch column on a small page with no margins. */
const COLUMN = [esc('&l2A'), esc('(0U'), esc('&a3M'), SANS, esc('&s0C'), esc('&l1F')];
const LIBERATION = assetFont('LiberationSans-Regular.ttf');

/**
 * Opens a job, runs a check and closes the job.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<any>|any} check Check.
 * @param {object} [o] Options of openJob.
 * @returns {Promise<any>} The result of the check.
 */
async function inspect(data, check, o) {
  const j = await openJob(fromBytes(data), o);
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
 * The texts of all pages of a job.
 * @param {object} j Job.
 * @returns {Promise<string[]>} Texts.
 */
const texts = (j) => Promise.all(j.pages().map((_, i) => j.pageText(i + 1).then((t) => t.text)));

/**
 * The color of one device dot of page 1 at 600 dpi.
 * @param {object} j Job.
 * @param {number} x Device x.
 * @param {number} y Device y.
 * @returns {Promise<number[]>} Red, green, blue.
 */
async function dot(j, x, y) {
  const img = await j.renderPage(1, { dpi: 600, region: { x, y, width: 1, height: 1 } });
  return [...img.pixels.slice(0, 3)];
}

/**
 * The fill colors of the marks of page 1.
 * @param {object[]} m Marks.
 * @returns {number[][]} Colors.
 */
const colors = (m) => m.map((q) => q.paint?.color);

/**
 * A field of a command detail.
 * @param {object} d Detail.
 * @param {string} name Field name.
 * @returns {*} Value.
 */
const field = (d, name) => d.fields.find((f) => f.name === name)?.value;

// ------------------------------------------------------------------ font widths

test('the first opening of a job finds the line ends that drawing finds (IG 5-6)', async () => {
  for (const word of ['ABCDABCD', 'iiiiiiiii', 'WWWWWWWWW']) {
    const data = bytes(esc('E'), ...COLUMN, word, '\f', esc('E'));
    loadFonts();
    const first = await inspect(data, texts);
    const again = await inspect(data, texts);
    assert.deepEqual(first, again, word);
    assert.equal(first.join(''), word);
  }
});

test('cursor moves measured with a printer font are the same on the first opening (IG 5-8)', async () => {
  for (const move of [esc('&a+5C'), '\t']) {
    const data = pcl(SANS, move, RECT);
    const x = (j) => j.displayList(1).then((d) => Math.round(d.marks[0].x));
    loadFonts();
    const first = await inspect(data, x);
    // text in the font loads it
    await inspect(pcl(SANS, 'A'), texts);
    assert.equal(first, await inspect(data, x));
  }
});

test('a user font with other widths moves the page breaks, as opening the job with it does', async () => {
  const data = bytes(esc('E'), ...COLUMN, 'iiiiiiiii', '\f', esc('E'));
  const font = (file) => [{ typeface: 4101, bytes: assetFont(file), fileName: file }];
  const fresh = await inspect(data, texts, { userFonts: font('LiberationSerif-Regular.ttf') });
  await inspect(data, async (j) => {
    await texts(j);
    const res = await j.setUserFonts(font('LiberationSerif-Regular.ttf'));
    assert.equal(res.pagesChanged, true);
    assert.deepEqual(res.errors, []);
    assert.deepEqual(await texts(j), fresh);
  }, { userFonts: font('LiberationMono-Regular.ttf') });
});

// ------------------------------------------------------------------ PCL 5

test('blank raster rows that ROP 0 turns black print the page (IG 13-10, Color TRM 5-5)', async () => {
  for (const rows of ['', esc('*b2Y')]) {
    const data = bytes(esc('E'), esc('&l0E'), POS, esc('*v1N'), esc('*v1O'), esc('*l0O'), esc('*t600R'), esc('*r8s2T'), esc('*r1A'), rows, esc('*rC'), esc('E'));
    await inspect(data, async (j) => {
      assert.equal(j.pages().length, 1);
      const m = (await j.displayList(1)).marks[0];
      assert.deepEqual(await dot(j, m.x, m.y), [0, 0, 0]);
    });
  }
});

test('font control 6 gives a printer font an ID that selects it again (IG 10-39)', async () => {
  const glyphs = (j) => j.displayList(1).then((d) => d.marks.filter((m) => m.t === 'glyph').map((m) => m.g.width));
  const want = await inspect(pcl(SANS, 'A'), glyphs);
  const pitch = softFont(5, { spacing: 0, pitch: 120, typeface: 999, symbolSet: 277 }, { 65: { ...block(8, 8), deltaX: 120 } });
  for (const before of [[], [pitch]]) {
    await inspect(pcl(...before, SANS, esc('*c5d6F'), MONO, esc('(5X'), 'A'), async (j) => {
      assert.deepEqual(await glyphs(j), want);
      assert.equal(j.diagnostics().filter((d) => d.code === 'missingFontId').length, 0);
    });
  }
  // deleting the ID leaves the font as it is: selecting the ID then finds nothing
  await inspect(pcl(SANS, esc('*c5d6F'), esc('*c5d2F'), MONO, esc('(5X'), 'A'), (j) => {
    assert.equal(j.diagnostics().filter((d) => d.code === 'missingFontId').length, 1);
  });
});

test('a font downloaded again with the same ID sets the HMI of its own pitch (IG 7-14)', async () => {
  const font = (pitch, size) => softFont(10, { spacing: 0, pitch, typeface: 999, symbolSet: 277 }, { 65: { ...block(size, size), deltaX: pitch } });
  for (const [p, q] of [[120, 240], [240, 120]]) {
    const m = await marks(font(p, 8), esc('(10X'), 'A', font(q, 12), 'AA', RECT);
    assert.deepEqual([m[1].x - m[0].x, m[2].x - m[1].x, m[3].x - m[2].x], [p / 2, q / 2, q / 2]);
  }
});

test('an underline in another print direction leaves the underlines before it in place (IG 5-12)', async () => {
  const rects = (m) => m.filter((q) => q.t === 'rect').map((q) => [q.x, q.y, q.w, q.h].map(Math.round));
  const before = rects(await marks(esc('&d3D'), esc('(s1p10v0s0b4101T'), esc('*p1000x1000Y'), 'AB'));
  const after = rects(await marks(esc('&d3D'), esc('(s1p10v0s0b4101T'), esc('*p1000x1000Y'), 'AB', esc('&a90P'), esc('*p1000x1000Y'), esc('(s1p36v0s0b4101T'), 'CD'));
  assert.deepEqual(after.slice(0, before.length), before);
});

test('a copy of a TrueType font keeps every glyph sent under a code (IG 11-15)', () => {
  const font = new SoftFont(1, { bitmap: false, scalable: true, format: 15 }, 0);
  font.addChar(196, Uint8Array.of(15, 0, 3), 10);
  font.addChar(196, Uint8Array.of(15, 0, 6), 20);
  const copy = font.copy(2, 30);
  assert.equal(copy.chars.get(196).length, 2);
  assert.equal(copy.charBytes, 6);
});

test('a bound TrueType font of a 7-bit type does not print codes above 255 (IG 10-11)', async () => {
  const font = trueTypeSoftFont(4, LIBERATION, { symbolSet: 277, typeface: 999, chars: { 65: 36, 0x100: 36 } });
  font[font.indexOf(0x57) + 4] = 0; // font type 0: 7 bit
  const m = await marks(font, esc('(4X'), esc('&t1008P'), new TextEncoder().encode('AĀA'));
  assert.deepEqual(m.filter((q) => q.t === 'glyph').map((q) => q.code), [65, 65]);
});

// ------------------------------------------------------------------ palettes of PCL and HP-GL/2

const RED_INDEX_1 = [esc('*v255A'), esc('*v0B'), esc('*v0C'), esc('*v1I'), esc('*v1S'), RECT];

test('after IN, PCL programs the palette of HP-GL/2 (IG 14-5, 14-31)', async () => {
  for (const before of [[], [esc('*r3U')]]) {
    assert.deepEqual(colors(await marks(...before, esc('%0B'), 'IN;', esc('%0A'), ...RED_INDEX_1)), [[255, 0, 0]]);
  }
});

test('a pen beyond the palette draws with the width of the pen SP wraps it to (Color TRM 7-17)', async () => {
  const width = async (gl) => {
    const m = await inspect(bytes(esc('E'), esc('&l0E'), esc('%0B'), gl, esc('%0A'), '\f', esc('E')), async (j) => (await j.displayList(1)).marks);
    return Math.round(m[0].bounds[3] - m[0].bounds[1]);
  };
  assert.equal(await width('IN;NP8;PW2,2;SP9;PA0,0;PD1000,0;'), await width('IN;NP8;PW2,2;SP2;PA0,0;PD1000,0;'));
  assert.equal(await width('IN;PW2,1;SP2;PA0,0;PD1000,0;'), await width('IN;PW2,1;SP1;PA0,0;PD1000,0;'));
});

test('CR and the references of a CID are one color range for PCL and HP-GL/2 (Color TRM 7-8)', async () => {
  assert.deepEqual(colors(await marks(esc('%0B'), 'IN;CR0,100,0,100,0,100;', esc('%0A'), esc('*v100A'), esc('*v0B'), esc('*v0C'), esc('*v1I'), esc('*v1S'), RECT)), [[255, 0, 0]]);
  const cid = esc('*v18W') + String.fromCharCode(0, 3, 8, 8, 8, 8, 0, 100, 0, 100, 0, 100, 0, 0, 0, 0, 0, 0);
  assert.deepEqual(colors(await marks(cid, esc('%0B'), 'PC1,100,0,0;SP1;PA0,0;PD1000,0;', esc('%0A'))), [[255, 0, 0]]);
});

test('NP keeps the color space and references of a CID palette (IG 17-16)', async () => {
  const cmy = esc('*v6W') + String.fromCharCode(1, 1, 2, 8, 8, 8);
  // the state at the start of page 2 has the palette NP left
  const p = await inspect(pcl(cmy, esc('%0B'), 'NP16;', esc('%0A'), RECT, '\f', RECT), (j) => j.ix.pages[1].snapshot.palette);
  assert.deepEqual([p.space, p.encoding, p.bitsPerIndex, p.colors.length, p.white, p.black], ['CMY', 1, 4, 16, [0, 0, 0], [255, 255, 255]]);
  assert.deepEqual(p.colors[15], [0, 0, 0]);
});

// ------------------------------------------------------------------ PCL XL

/**
 * Glyph codes and diagnostics of a one-page PCL XL job.
 * @param {(w: XlWriter) => void} draw Page content.
 * @returns {Promise<{codes: number[], diagnostics: string[]}>} Result.
 */
const xlPage = (draw) => inspect(xlSession((w) => {
  w.beginPage();
  draw(w);
  w.endPage();
}), async (j) => ({ codes: (await j.displayList(1)).marks.filter((m) => m.t === 'glyph').map((m) => m.code), diagnostics: j.diagnostics().map((d) => d.code) }));

const COURIER = (w) => w.attr('FontName', 'ubyte_array', 'Courier         ').attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 629).op('SetFont');

test('a PCL font is selected for PCL XL text after PassThrough data with 2-byte text (XL30 §2.3)', async () => {
  const text = (w) => w.attr('PCLSelectFont', 'ubyte_array', esc('(19U') + esc('(s0p12h0s0b4099T')).op('SetFont')
    .attr('Point', 'sint16_xy', [600, 600]).op('SetCursor').attr('TextData', 'ubyte_array', 'AB').attr('XSpacingData', 'ubyte_array', [60, 60]).op('Text');
  const r = await xlPage((w) => {
    w.op('PassThrough').data(esc('&t2P'));
    text(w);
  });
  assert.deepEqual(r.codes, [65, 66]);
  assert.ok(!r.diagnostics.includes('missingGlyph'));
});

test('closed figures leave a cursor, also after NewPath (XL20 §5.2)', async () => {
  for (const fig of ['Rectangle', 'Ellipse', 'RoundRectangle', 'Chord', 'Pie']) {
    const r = await xlPage((w) => {
      COURIER(w);
      w.op('NewPath').attr('BoundingBox', 'uint16_box', [300, 300, 500, 500]);
      if (fig === 'RoundRectangle') w.attr('EllipseDimension', 'uint16_xy', [20, 20]);
      if (fig === 'Chord' || fig === 'Pie') w.attr('StartPoint', 'sint16_xy', [500, 400]).attr('EndPoint', 'sint16_xy', [400, 300]);
      w.op(fig).attr('TextData', 'ubyte_array', 'H').attr('XSpacingData', 'ubyte_array', [60]).op('Text');
    });
    assert.ok(!r.diagnostics.includes('xlSequence'), fig);
  }
});

test('vertical writing and glyph substitution are named as drawn horizontally (XL20 §5.10, §6.5)', async () => {
  const r = await xlPage((w) => {
    w.attr('WritingMode', 'ubyte', 1).op('SetCharAttributes');
    w.attr('CharSubModeArray', 'ubyte_array', [1]).op('SetCharSubMode');
  });
  assert.equal(r.diagnostics.filter((d) => d === 'xlFeatureIgnored').length, 2);
});

test('a data source opened in a stream sets the byte order of the pages after it (XL20 §5.5)', async () => {
  const w = new XlWriter();
  w.beginSession().openDataSource();
  const body = new XlWriter().op('CloseDataSource').attr('SourceType', 'ubyte', 0).attr('DataOrg', 'ubyte', 0).op('OpenDataSource').bytes();
  w.attr('StreamName', 'ubyte_array', 'Org').op('BeginStream').attr('StreamDataLength', 'uint32', body.length).op('ReadStream').data(body).op('EndStream');
  w.attr('StreamName', 'ubyte_array', 'Org').op('ExecStream');
  w.beginPage().endPage().op('CloseDataSource').op('EndSession');
  await inspect(xlJob(w), (j) => assert.equal(j.ix.pages[0].xl.dataOrg, 0));
});

// ------------------------------------------------------------------ search

test('rotated text is found as a word (FR-070)', async () => {
  for (const angle of [0, 30, 90, 180, 270]) {
    const data = xlSession((w) => w.beginPage().attr('PageOrigin', 'sint16_xy', [1800, 1800]).op('SetPageOrigin')
      .attr('PageAngle', 'sint16', angle).op('SetPageRotation')
      .attr('FontName', 'ubyte_array', 'Courier         ').attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 629).op('SetFont')
      .attr('Point', 'sint16_xy', [0, 0]).op('SetCursor').attr('TextData', 'ubyte_array', 'TEST').attr('XSpacingData', 'uint16_array', [60, 60, 60, 60]).op('Text').endPage());
    await inspect(data, async (j) => {
      assert.equal((await j.pageText(1)).text, 'TEST', `${angle}°`);
      assert.equal((await j.search('TEST')).hits.length, 1);
    });
  }
  for (const angle of [90, 180, 270]) {
    const data = xlSession((w) => w.beginPage().op('PassThrough').data(esc(`&a${angle}P`) + POS + MONO + 'TEST').endPage());
    await inspect(data, async (j) => assert.equal((await j.search('TEST')).hits.length, 1, `PCL ${angle}°`));
  }
});

test('a CJK query of one character repeated is one hit, its bigram two (FR-070)', () => {
  const hits = (text, query) => searchPage(1, { text, runs: [{ text, start: 0, boxes: Array.from(text, (_, i) => [i, 0, i + 1, 1]) }] }, queryWords(query))
    .map((h) => [h.start, h.end]);
  for (const text of ['日日日', '한한한', 'パパパ']) assert.deepEqual(hits(text, text), [[0, 3]]);
  assert.deepEqual(hits('日日日', '日日'), [[0, 2], [1, 3]]);
  assert.deepEqual(hits('東京大学と東京', '東京大学'), [[0, 4]]);
});

// ------------------------------------------------------------------ command inspector

/**
 * Opens a PCL 5 job, indexed with a given read size, runs a check and closes it.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<any>} check Check.
 * @param {number} [sliceSize] Read size of the index.
 * @returns {Promise<any>} Result.
 */
async function inspectSliced(data, check, sliceSize) {
  const src = fromBytes(data);
  const j = sliceSize ? new Job(src, await buildIndex(src, { sliceSize }), { state: 'ready', language: 'pcl5' }) : await openJob(src);
  try {
    return await check(j);
  } finally {
    await j.close();
  }
}

test('a character cut by a read boundary leaves the rows of later commands as they are', async () => {
  const start = esc('E') + esc('&l0E') + POS;
  const utf = esc('(18N') + esc('&t83P') + 'A';
  const tail = Buffer.from('ÄB').toString('latin1') + esc('&t0P') + POS + RECT + '\f';
  for (const split of [0, 1, 2]) {
    await inspectSliced(bytes(start, utf, tail), async (j) => {
      const r = (await j.displayList(1)).marks.find((m) => m.t === 'rect');
      const hit = await j.hitTest(1, r.x + 10, r.y + 10);
      assert.equal((await j.commandDetail(hit.commandRow)).view.key, '*cP', `split ${split}`);
    }, start.length + utf.length + split);
  }
});

test('a transparent white pattern dot shows the mark below it on a hit (IG 16-5, XL20 pp. 126-128)', async () => {
  const pattern = withData('*c', 'W', Uint8Array.of(0, 0, 1, 0, 0, 8, 0, 8, ...Array(8).fill(0)));
  await inspect(pcl(esc('*r3U'), esc('*v1S'), RECT, esc('*v0S'), esc('*v0O'), esc('*c5G'), pattern, esc('*c30a30b5g4P')), async (j) => {
    const m = (await j.displayList(1)).marks;
    const hit = await j.hitTest(1, m[0].x + 15, m[0].y + 15);
    assert.equal(hit.commandRow, m[0].row);
  });
  const red = [255, 0, 0];
  const data = xlSession((w) => {
    w.beginPage();
    w.colorSpace('eRGB').source('brush', [0, 255, 0]).rect([500, 500, 1200, 1200]);
    w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit').attr('SourceWidth', 'uint16', 2).attr('SourceHeight', 'uint16', 2)
      .attr('DestinationSize', 'uint16_xy', [2, 2]).attr('PatternDefineID', 'sint16', 5).attr('PatternPersistence', 'ubyte', 'ePagePattern').op('BeginRastPattern');
    w.attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 2).attr('CompressMode', 'ubyte', 'eNoCompression').op('ReadRastPattern')
      .data(Uint8Array.of(...red, 255, 255, 255, 0, 0, 255, 255, 255, ...red, 0, 0)).op('EndRastPattern');
    w.attr('TxMode', 'ubyte', 'eTransparent').op('SetPatternTxMode');
    w.attr('PatternSelectID', 'sint16', 5).op('SetBrushSource').rect([600, 600, 900, 900]);
    w.endPage();
  });
  await inspect(data, async (j) => {
    const m = (await j.displayList(1)).marks;
    assert.deepEqual(await dot(j, 751, 750), [0, 255, 0]);
    assert.equal((await j.hitTest(1, 751, 750)).commandRow, m[0].row);
    assert.equal((await j.hitTest(1, 750, 750)).commandRow, m[m.length - 1].row);
  });
});

const RASTER_HEAD = esc('*t600R') + esc('*r8s4T') + esc('*r1A');
const RASTER_ROW = esc('*b1W') + '\xff';

test('a command in a macro defined without an ID number is traced to its page', async () => {
  const named = esc('&n2W') + '\x04X';
  for (const [def, run] of [['', ''], [named, named], [esc('&f7Y') + named, named]]) {
    for (const body of [RECT, RASTER_HEAD + RASTER_ROW + esc('*rC')]) {
      await inspect(bytes(...SETUP, def, esc('&f0X'), body, esc('&f1X'), run, esc('&f3X'), '\f'), async (j) => {
        const m = (await j.displayList(1)).marks[0];
        const hit = await j.hitTest(1, m.x + 1, m.y);
        const d = await j.commandDetail(hit.commandRow);
        assert.equal(d.drawsOn, 1);
        assert.equal((await j.marksOf(hit.commandRow))?.page, 1);
        assert.equal(!!d.preview, body !== RECT);
      });
    }
  }
});

test('the compression method of a transfer is the one in effect, not one in a macro body', async () => {
  const def = esc('&f7y0X') + esc('*b2M') + esc('&f1X');
  for (const prefix of [def, def + esc('&f7y3X')]) {
    await inspect(bytes(...SETUP, prefix, RASTER_HEAD, RASTER_ROW, esc('*rC'), '\f'), async (j) => {
      const m = (await j.displayList(1)).marks[0];
      const d = await j.commandDetail(m.row + 1);
      assert.equal(m.data[0], 255);
      assert.equal(field(d, 'Compression method').split(' ')[0], '0');
    });
  }
});

test('the row of a transfer in the image counts skipped rows and ignores commands raster mode ignores', async () => {
  for (const [middle, y] of [[esc('*b2Y'), 4], [esc('*v1S'), 2], [esc('*r1A'), 2]]) {
    await inspect(bytes(...SETUP, RASTER_HEAD, RASTER_ROW, middle, RASTER_ROW, esc('*rC'), '\f'), async (j) => {
      const ms = (await j.displayList(1)).marks;
      const d = await j.commandDetail(ms[0].row + 3);
      assert.equal(ms.length, 1);
      assert.equal(Number(field(d, 'Row in image')), y);
      assert.equal(d.drawsOn, 1);
      assert.ok(d.preview);
    });
  }
});
