/**
 * Regressions found by comparing version 2.0.0-beta.6 with the HP manuals: the floating cursor,
 * fonts, patterns and symbol sets changed inside macros, TrueType fonts downloaded again, IDs of
 * printer fonts, codes beyond an 8-bit symbol set, HP-GL/2 pens in CMY and Lab palettes, labels
 * without a pen, blank raster images with a white pattern (IG 3, 5, 7, 8, 10, 13, 14, 16, 18,
 * Color TRM 7), and the text, paths, fonts, copies and paper of PCL XL and PJL (XL20, XL30).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openJob, fromBytes, setFontLoader } from '../../src/lib/index.js';
import { bytes, esc, softFont, block, trueTypeSoftFont, assetFont, withData, macro, UEL, pjl, sfnt, sfntTables } from '../helpers/pcl-builder.js';
import { xlJob, xlSession, XlWriter, fontHeader, gtSegment, trueTypeChar } from '../helpers/pxl-builder.js';

setFontLoader((file) => readFile(new URL(`../../assets/fonts/${file}`, import.meta.url)));

/** Letter paper: one inch is 600 dots, the page 6600 dots high. */
const LETTER = [esc('E'), esc('&l2A')];
/** Rectangle of 60 × 60 dots at the cursor. */
const RECT = esc('*c30a30b0P');
/** Cursor one inch in. */
const POS = [esc('&l0E'), esc('*p300x300Y')];
/** Proportional printer font (Arial). */
const ARIAL = esc('(s1p12v0s0b4148T');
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
 * Marks of every page of a PCL 5 job on Letter paper.
 * @param {...(string|Uint8Array|Array)} parts Job parts.
 * @returns {Promise<object[][]>} Marks by page.
 */
const pagesOf = (...parts) => inspect(bytes(LETTER, ...parts), (j) => Promise.all(j.pages().map((p) => j.displayList(p.number).then((d) => d.marks))));

/**
 * Position of the first mark of page 1.
 * @param {...(string|Uint8Array|Array)} parts Job parts.
 * @returns {Promise<number[]>} Device x and y.
 */
const firstAt = async (...parts) => {
  const [m] = (await pagesOf(...parts))[0];
  return [m.x, m.y];
};

/**
 * The page texts of a job.
 * @param {...(string|Uint8Array|Array)} parts Job parts.
 * @returns {Promise<string[]>} Texts.
 */
const texts = (...parts) => inspect(bytes(LETTER, ...parts), (j) => Promise.all(j.pages().map((p) => j.pageText(p.number).then((t) => t.text))));

// ------------------------------------------------------------------ floating cursor

test('a cursor nothing has moved yet follows the top margin and the line spacing (IG 3-8, 7-21, 8-6)', async () => {
  const x = 150;
  assert.deepEqual(await firstAt(RECT), [x, 375]);
  assert.deepEqual(await firstAt(esc('&l0E'), RECT), [x, 75]);
  assert.deepEqual(await firstAt(esc('&l12D'), RECT), [x, 337.5]);
  assert.deepEqual(await firstAt(esc('&l8C'), RECT), [x, 375]);
  assert.deepEqual(await firstAt(esc('&l16C'), RECT), [x, 450]);
  assert.deepEqual(await firstAt(esc('&l3E'), esc('&l12D'), RECT), [x, 337.5]);
  assert.deepEqual(await firstAt(esc('&a10L'), RECT), [x + 600, 375]);
  // the margin moves back too
  assert.deepEqual(await firstAt(esc('&a10L'), esc('9'), RECT), [x, 375]);
});

test('printable data and cursor commands fix the cursor (IG 8-6)', async () => {
  const x = 150;
  for (const [fix, y] of [['\r', 375], ['\n', 475], [esc('&a0R'), 375], [esc('*p+0Y'), 375], [esc('*p0X'), 375], [esc('&f0S') + esc('&f1S'), 375]]) {
    assert.deepEqual(await firstAt(fix, esc('&l0E'), RECT), [x, y], JSON.stringify(fix));
  }
  const [m] = await pagesOf(RECT, esc('&l0E'), RECT);
  assert.deepEqual(m.map((q) => q.y), [375, 375]);
  // neither do commands that move nothing, nor the entry to HP-GL/2 without a drawing
  for (const keep of [esc('&f0S'), '\x0f', esc('%0B') + 'IN;SP1;' + esc('%0A'), esc('*t300R'), esc('&s1C')]) {
    assert.deepEqual(await firstAt(keep, esc('&l0E'), RECT), [x, 75], JSON.stringify(keep));
  }
});

test('as many lines fit on a page without a top margin as its text length says (IG 7-21)', async () => {
  const pages = await texts(esc('&l0E'), esc('&l66F'), Array.from({ length: 66 }, (_, i) => `${i ? '\r\n' : ''}L${i}`));
  assert.equal(pages.length, 1);
});

test('a floating cursor floats on through a page format, a print direction and a macro call (IG 7-12, 18-4)', async () => {
  assert.deepEqual(await firstAt(esc('*p900x900Y'), esc('&l1O'), esc('&l0E'), RECT), [75, 6600 - 120 - 60]);
  // the first line of the text area turned by 90 degrees
  const [x, y] = await firstAt(esc('&l0E'), esc('&a90P'), RECT);
  assert.deepEqual([x, y], [150 + 75, 6600 - 300 - 60]);
  // the margin of a called macro ends with it, the one of an executed macro stays
  assert.deepEqual(await firstAt(macro(1, esc('&l0E')), esc('&f3X'), RECT), [150, 375]);
  assert.deepEqual(await firstAt(macro(1, esc('&l0E')), esc('&f2X'), RECT), [150, 75]);
});

// ------------------------------------------------------------------ resources in macros

/** Soft font 5 with a block for A, 20 dots high, and font 6 with one of 40 dots. */
const FONT5 = softFont(5, { spacing: 1 }, { 65: block(20, 20) });
const FONT6 = softFont(6, { spacing: 1 }, { 65: block(40, 40) });

test('a macro changes fonts where it is called, not where it was defined (IG 18-2)', async () => {
  const heights = (m) => m.map((q) => (q.fontId === 5 || q.fontId === 6 ? q.g.height : null));
  // the font is deleted on page 2: page 1 still has it
  let p = await pagesOf(FONT5, macro(1, esc('*c5d2F')), esc('(5X'), 'A\f', esc('&f1y2X'), 'A\f');
  assert.deepEqual(heights(p[0]), [20]);
  assert.equal(p[1][0].fontId, -1);
  // the macro was defined before the font it deletes
  p = await pagesOf(macro(1, esc('*c5d2F')), FONT5, esc('(5X'), 'A\f', esc('&f1y2X'), 'A\f');
  assert.deepEqual(heights(p[0]), [20]);
  assert.equal(p[1][0].fontId, -1);
});

test('the commands of a macro take effect one after the other (IG 18-2)', async () => {
  const shown = (m) => m.map((q) => [q.fontId, q.g.height]);
  // downloaded and printed, printed and deleted, and replaced in the same macro
  let p = await pagesOf(macro(1, FONT5, esc('(5X'), 'A', esc('*c5d2F')), esc('&f1y2X'));
  assert.deepEqual(shown(p[0]), [[5, 20]]);
  p = await pagesOf(macro(1, FONT5, esc('(5X'), 'A', softFont(5, { spacing: 1 }, { 65: block(30, 30) }), 'A'), esc('&f1y2X'));
  assert.deepEqual(shown(p[0]), [[5, 20], [5, 30]]);
  p = await pagesOf(FONT5, macro(1, esc('(5X'), 'A', esc('*c5d65e3F'), 'A'), esc('&f1y2X'), '\f', esc('(5X'), 'A');
  assert.deepEqual(p.map((m) => shown(m)), [[[5, 20]]]);
  // in a macro called by a macro, and on the pages a macro ejects itself
  p = await pagesOf(FONT6, macro(2, esc('*c6d2F')), macro(1, esc('(6X'), 'A\f', esc('(6X'), 'A', esc('&f2y2X'), 'A\f'), esc('&f1y2X'));
  assert.deepEqual(p.map((m) => m.map((q) => q.fontId)), [[6], [6, -1]]);
});

test('patterns and symbol sets of a macro belong to its call (IG 16-18, 12-11, 18-2)', async () => {
  const pattern = (v) => withData('*c7g', 'W', Uint8Array.of(0, 0, 1, 0, 0, 8, 0, 8, v, v, v, v, v, v, v, v));
  const fill = esc('*c30a30b7g4P');
  const p = await pagesOf(pattern(0xff), macro(1, pattern(0x0f)), fill, '\f', esc('&f1y2X'), fill);
  assert.deepEqual(p.map((m) => m[0].paint.density), [1, 0.5]);
  const gone = await pagesOf(pattern(0xff), macro(1, esc('*c7g2Q')), fill, '\f', RECT, esc('&f1y2X'), fill);
  assert.deepEqual(gone.map((m) => m.length), [1, 1]);
});

// ------------------------------------------------------------------ fonts

/** Glyph index of a character of Liberation Sans. */
const GID = { A: 36, W: 58 };

test('a TrueType font downloaded again brings its own HMI (IG 7-14)', async () => {
  // the space of the second font is as wide as a W
  const font = (space) => trueTypeSoftFont(10, LIBERATION, { chars: { 0x20: space, 0x41: GID.A } });
  const at = async (...before) => {
    const m = (await pagesOf(before, esc('(10X'), 'A\r', esc('&a+1C'), RECT))[0];
    return m[m.length - 1].x;
  };
  const wide = await at(font(GID.W));
  const narrow = await at(font(3));
  assert.ok(wide > narrow * 1.2, `${wide} and ${narrow}`);
  assert.equal(await at(font(3), esc('(10X'), 'A\r', font(GID.W)), wide);
});

test('an ID assigned to a printer font leaves the symbol set free and is not taken by a soft font (IG 10-39)', async () => {
  // Windows Latin 1 selected after the assignment stays selected
  assert.deepEqual(await texts(esc('(8U'), ARIAL, esc('*c10d6F'), esc('(19U'), esc('(10X'), '\x80A'), ['€A']);
  // a downloaded font with the same characteristics does not take its place
  const like = softFont(5, { spacing: 1, typeface: 4148, height: 200, symbolSet: 277 }, { 65: block(20, 20) });
  const ids = async (...parts) => (await pagesOf(like, ...parts, 'A'))[0].map((q) => q.fontId);
  const SAME = [esc('(8U'), ARIAL];
  assert.deepEqual(await ids(SAME), [5]);
  assert.deepEqual(await ids(esc('*c5d2F'), SAME, esc('*c10d6F'), like, esc('(10X')), [-1]);
  // any characteristic selected afterwards selects by characteristics again
  assert.deepEqual(await ids(esc('*c5d2F'), SAME, esc('*c10d6F'), like, esc('(10X'), esc('(s0B')), [5]);
});

test('assigning the ID a printer font already has changes nothing (IG 10-39)', async () => {
  const job = bytes(LETTER, ARIAL, esc('*c10d6F'), esc('*c10d5F'), esc('(10X'), esc('*c10d6F'), esc('E'), esc('(10X'), 'A');
  await inspect(job, (j) => assert.deepEqual(j.diagnostics().filter((d) => d.code === 'missingFontId'), []));
});

test('a code beyond an 8-bit symbol set prints nothing and does not move the cursor (IG 5-18)', async () => {
  const x = async (...text) => (await pagesOf(esc('(8U'), esc('&t2P'), Uint8Array.of(...text)))[0].map((m) => m.x);
  assert.deepEqual(await x(0x4e, 0x2d, 0x00, 0x41), await x(0x00, 0x41));
  await inspect(bytes(LETTER, esc('(8U'), esc('&t2P'), Uint8Array.of(0x4e, 0x2d, 0x00, 0x41)), (j) => {
    assert.deepEqual(j.diagnostics().filter((d) => d.code === 'missingGlyph'), []);
  });
});

// ------------------------------------------------------------------ colors and HP-GL/2

/** Short Configure Image Data for a color space with 8 bits per index and per primary. */
const cid = (space) => withData('*v', 'W', Uint8Array.of(space, 1, 8, 8, 8, 8));
/** HP-GL/2 instructions between entering and leaving HP-GL/2. */
const gl = (text) => esc('%0B') + text + esc('%0A');
/** Colors of the marks of page 1. */
const colorsOf = async (...parts) => (await pagesOf(...parts))[0].map((m) => m.paint.color);

test('a color beyond the pens of an HP-GL/2 palette wraps around as its pens do (IG 14-41)', async () => {
  const at = (n) => colorsOf(esc('*r3U'), gl('IN;'), esc(`*v${n}S`), RECT);
  assert.deepEqual(await at(8), [[0, 0, 0]]);
  assert.deepEqual(await at(9), [[255, 0, 0]]);
  assert.deepEqual(await at(7), [[0, 255, 255]]);
  // other palettes wrap around all their entries
  assert.deepEqual(await colorsOf(esc('*r3U'), esc('*v9S'), RECT), [[255, 0, 0]]);
});

test('pen colors are red, green and blue in every color space (Color TRM 7-16, 7-18)', async () => {
  const LINE = 'SP1;PA0,0;PD1000,0;';
  for (const space of [0, 1, 3, 4]) {
    assert.deepEqual(await colorsOf(cid(space), gl(`PC1,255,0,0;${LINE}`)), [[255, 0, 0]], `space ${space}`);
    assert.deepEqual(await colorsOf(cid(space), gl(`CR0,100,0,100,0,50;PC1,100,0,25;${LINE}`)), [[255, 0, 128]], `space ${space} with a range`);
    assert.deepEqual(await colorsOf(cid(space), gl(`CR0,100,0,100,0,100;CR;PC1,0,255,0;${LINE}`)), [[0, 255, 0]], `space ${space} with the default range`);
  }
  // the default range leaves the references of a CMY palette as they are: no ink is white
  const cyan = [esc('*v255A'), esc('*v0B'), esc('*v0C'), esc('*v1I'), esc('*v1S'), RECT];
  assert.deepEqual(await colorsOf(cid(1), cyan), [[0, 255, 255]]);
  assert.deepEqual(await colorsOf(cid(1), gl('CR;'), cyan), [[0, 255, 255]]);
});

test('a label marks the page only with a pen, and with control codes that print (TRM 22-38, 23-86)', async () => {
  const count = async (text) => (await pagesOf(gl(text))).length;
  assert.equal(await count('IN;LBHello\x03;'), 0);
  assert.equal(await count('IN;SP1;LBHello\x03;'), 1);
  assert.equal(await count('IN;SP1;LB  \x03;'), 0);
  assert.equal(await count('IN;SP1;SD1,341;TD1;LB\x01\x03;'), 1);
  assert.equal(await count('IN;SP1;SD1,341;LB\x01\x03;'), 0);
});

// ------------------------------------------------------------------ raster graphics

test('an image without rows prints if its zeros show in the current pattern (IG 13-10, 16-5)', async () => {
  const empty = [esc('*r10s10t0A'), esc('*rC')];
  const count = async (...setup) => (await pagesOf(...setup, empty)).length;
  // the white pattern copied over the page shows nothing, the foreground color does
  assert.equal(await count(esc('*v1N'), esc('*v1T'), esc('*l240O')), 0);
  assert.equal(await count(esc('*v1N'), esc('*l240O')), 1);
  // a user pattern with colors of its own does not depend on the foreground color
  const red = withData('*c7g', 'W', Uint8Array.of(1, 0, 8, 0, 0, 1, 0, 1, 1));
  assert.equal(await count(esc('*r3U'), red, esc('*v7S'), esc('*v1N'), esc('*c7G'), esc('*v4T'), esc('*l240O')), 1);
});

test('the inspector counts the rows of adaptive blocks and of ignored transfers (IG 13-13, 13-19)', async () => {
  const rowsOf = (setup, ...rows) => inspect(bytes(LETTER, esc('*t300R'), esc('*r8S'), setup, esc('*r1A'), ...rows, esc('*rC')), async (j) => {
    const out = [];
    for (let r = 0; r < j.commandCount(); r++) {
      const d = await j.commandDetail(r);
      const f = d.fields?.find((x) => x.name === 'Row in image');
      if (f) out.push(Number(f.value));
    }
    return out;
  });
  const row = (...d) => withData('*b', 'W', Uint8Array.of(...d));
  // ten blank rows, one row, two rows
  assert.deepEqual(await rowsOf('', esc('*b5M'), row(4, 0, 10), row(0, 0, 1, 255), row(5, 0, 1)), [1, 11, 12]);
  // an odd number of run-length bytes is ignored
  assert.deepEqual(await rowsOf('', esc('*b1M'), row(255), row(0, 255), row(0, 255)), [1, 1, 2]);
  // rows past the raster height
  assert.deepEqual(await rowsOf(esc('*r2T'), row(255), row(255), row(255), row(255)), [1, 2, 3, 3]);
});

// ------------------------------------------------------------------ PCL XL and PJL

/** SetFont for the printer's Courier. */
const COURIER = (w) => w.attr('FontName', 'ubyte_array', 'Courier         ').attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 629).op('SetFont');
/** Prints a text at the cursor. */
const print = (w, text) => w.attr('TextData', 'ubyte_array', text).attr('XSpacingData', 'ubyte_array', Array(text.length).fill(60)).op('Text');

/**
 * Marks, text and diagnostics of page 1 of a PCL XL job with one page.
 * @param {(w: XlWriter) => void} draw Page content.
 * @returns {Promise<{marks: object[], text: string, codes: string[]}>} Result.
 */
const xlPage = (draw) => inspect(xlSession((w) => {
  w.beginPage();
  draw(w);
  w.endPage();
}), async (j) => ({ marks: (await j.displayList(1)).marks, text: (await j.pageText(1)).text, codes: j.diagnostics().map((d) => d.code) }));

test('PCL fonts print PCL XL text while the PCL data has display functions on (XL30 §2.3)', async () => {
  for (const text of ['A', 'AB']) {
    const r = await xlPage((w) => {
      w.op('PassThrough').data(esc('Y'));
      w.attr('PCLSelectFont', 'ubyte_array', esc('(8U') + esc('(s0p12h0s0b4099T')).op('SetFont').attr('Point', 'sint16_xy', [600, 600]).op('SetCursor');
      print(w, text);
    });
    assert.equal(r.text, text);
  }
});

test('SetPathToClip leaves the cursor, and closed figures set one (XL20 pp. 118, 173)', async () => {
  const at = async (draw) => {
    const r = await xlPage((w) => {
      COURIER(w);
      draw(w);
      print(w, 'A');
    });
    assert.equal(r.text, 'A');
    const { bounds } = r.marks[r.marks.length - 1];
    return [Math.round(bounds[0]), Math.round(bounds[3])];
  };
  const cursor = (w) => w.attr('Point', 'sint16_xy', [1000, 1000]).op('SetCursor');
  assert.deepEqual(await at((w) => cursor(w).op('SetPathToClip')), await at(cursor));
  const start = await at((w) => w.attr('Point', 'sint16_xy', [300, 300]).op('SetCursor'));
  for (const fig of ['RectanglePath', 'EllipsePath', 'RoundRectanglePath', 'ChordPath', 'PiePath']) {
    assert.deepEqual(await at((w) => {
      w.op('NewPath').attr('BoundingBox', 'uint16_box', [300, 300, 500, 500]);
      if (fig === 'RoundRectanglePath') w.attr('EllipseDimension', 'uint16_xy', [20, 20]);
      if (fig === 'ChordPath' || fig === 'PiePath') w.attr('StartPoint', 'sint16_xy', [500, 400]).attr('EndPoint', 'sint16_xy', [400, 300]);
      w.op(fig).op('SetPathToClip');
    }), start, fig);
  }
});

test('a TrueType font without a usable head table does not stop the page (XL20 App. K)', async () => {
  const tables = sfntTables(LIBERATION);
  const segments = {
    'no tables': Uint8Array.of(0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    'short head': sfnt(new Map([['head', tables.get('head').subarray(0, 20)], ['hhea', tables.get('hhea')]])),
  };
  for (const [name, data] of Object.entries(segments)) {
    const r = await xlPage((w) => {
      w.font('Broken          ', fontHeader({ scaling: 'truetype', segments: [{ id: 'GT', data }] }));
      w.chars('Broken          ', [{ code: 65, data: trueTypeChar(LIBERATION, GID.A, { cls: 1, advance: 1000 }) }]);
      w.attr('FontName', 'ubyte_array', 'Broken          ').attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 590).op('SetFont');
      w.attr('Point', 'sint16_xy', [600, 600]).op('SetCursor');
      print(w, 'A');
      w.rect([100, 100, 200, 200]);
    });
    assert.ok(r.marks.some((m) => m.t === 'rect' || m.t === 'path'), `${name}: the rectangle is drawn`);
    assert.ok(r.codes.includes('xlAttribute'), `${name}: reported`);
  }
  const good = await xlPage((w) => w.font('Good            ', fontHeader({ scaling: 'truetype', segments: [gtSegment(LIBERATION)] })));
  assert.ok(!good.codes.includes('xlAttribute'));
});

test('a page with PageCopies 0 is not printed, but its settings stay (XL20 pp. 55-56)', async () => {
  const data = xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' }).rect([100, 100, 200, 200]).endPage();
    w.beginPage({ size: 'eLegalPaper' }).rect([100, 100, 200, 200]).endPage(0);
    // without MediaSize the page keeps the size of the last one
    w.attr('Orientation', 'ubyte', 'ePortraitOrientation').op('BeginPage').rect([300, 300, 400, 400]).endPage(2);
  });
  await inspect(data, async (j) => {
    assert.deepEqual(j.pages().map((p) => [p.number, p.copies]), [[1, 1], [2, 2]]);
    assert.equal(j.ix.pages[1].xl.mediaName, 'Legal');
    const { marks } = await j.displayList(2);
    assert.ok(marks.length > 0 && marks.every((m) => (m.bounds?.[0] ?? m.x) >= 290), 'only its own marks');
  });
  // PCL 5 data after a page that is not printed starts a page of its own
  const w = new XlWriter();
  w.beginSession().openDataSource().beginPage().rect([100, 100, 200, 200]).endPage(0).op('CloseDataSource').op('EndSession');
  await inspect(bytes(xlJob(w), pjl('ENTER LANGUAGE=PCL'), LETTER, 'AB', esc('E'), UEL), async (j) => {
    assert.equal(j.pages().length, 1);
    assert.equal((await j.pageText(1)).text, 'AB');
  });
});

test('PJL names the custom paper and the Japanese postcards for PCL 5 and PCL XL (PJL TRM ch. 6)', async () => {
  const sizes = async (...lines) => {
    const head = [UEL, ...lines.map((l) => pjl(l))];
    const pcl = bytes(head, pjl('ENTER LANGUAGE=PCL'), esc('E'), 'A', esc('E'), UEL);
    const w = new XlWriter();
    w.beginSession().openDataSource().attr('Orientation', 'ubyte', 'ePortraitOrientation').op('BeginPage').rect([100, 100, 200, 200]).endPage().op('CloseDataSource').op('EndSession');
    const xl = xlJob(w, { pjlLines: lines });
    const out = [];
    for (const data of [pcl, xl]) {
      await inspect(data, async (j) => {
        const { width, height } = await j.displayList(1);
        out.push([Math.round((width / 600) * 25.4), Math.round((height / 600) * 25.4)]);
      });
    }
    return out;
  };
  assert.deepEqual(await sizes('SET PAPER=CUSTOM', 'SET PAPERWIDTH=3600', 'SET PAPERLENGTH=5040'), [[127, 178], [127, 178]]);
  assert.deepEqual(await sizes('SET PAPER=JPOST'), [[100, 148], [100, 148]]);
  assert.deepEqual(await sizes('SET PAPER=JPOSTD'), [[148, 200], [148, 200]]);
  // a custom paper without its dimensions is the default paper
  assert.deepEqual(await sizes('SET PAPER=CUSTOM'), [[210, 297], [210, 297]]);
});
