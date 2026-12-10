/**
 * Regressions found by comparing version 0.9.11 with PCLParaphernalia: text parsing methods of
 * more than one byte per character (IG 5-17, 5-18) and UTF-8, display functions mode (IG 5-11),
 * string macro IDs (IG A-2), downloaded symbol sets (IG 12-6 to 12-11), the graphics of PC-8 at
 * control codes (IG 5-10), the compression method set before a raster block in the inspector
 * (IG 13-12) and Define Logical Page (`Esc&a#W`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc } from '../helpers/pcl-builder.js';

/** Letter, portrait, no margins, cursor one inch in. */
const SETUP = [esc('E'), esc('&l2a0o0s1l0E'), esc('&a0L'), esc('*p300x300Y')];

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
 * Page count and the text of page 1.
 * @param {Uint8Array} data Job bytes.
 * @returns {Promise<{pages: number, text: string}>} Result.
 */
function pagesAndText(data) {
  return inspect(data, async (j) => ({ pages: j.pages().length, text: (await j.pageText(1)).text }));
}

test('PCL 5: the second byte of a 2-byte character is never a control code or Esc (IG 5-17)', async () => {
  // strict 2-byte parsing: U+010C, U+1B45; escape sequences come after a null byte
  for (const pair of ['\x01\x0c', '\x1b\x45']) {
    const data = bytes(...SETUP, esc('(18N'), esc('&t2P'), `\x00A${pair}\x00B\x00`, esc('&t0P'), '\f', esc('E'));
    assert.equal((await pagesAndText(data)).pages, 1, JSON.stringify(pair));
  }
  // control codes are sent as two bytes too: 0x00 0x0D is a CR
  const cr = await pagesAndText(bytes(...SETUP, esc('(18N'), esc('&t2P'), '\x00A\x00\x0d\x00\x0a\x00B\x00', esc('&t0P'), '\f'));
  assert.equal(cr.text.replace(/\s+/g, ' ').trim(), 'A B');
  // 1- or 2-byte Asian 8-bit: 0x81 0x0C is one character
  const asian = await pagesAndText(bytes(...SETUP, esc('&t38P'), '\x81\x0c', esc('&t0P'), esc('*c30a30b0P'), '\f', esc('E')));
  assert.equal(asian.pages, 1);
  // a reset returns to 1-byte parsing
  assert.equal((await pagesAndText(bytes(...SETUP, esc('&t38P'), esc('E'), 'A\x81\x0cB'))).pages, 2);
});

test('PCL 5: UTF-8 text with the Unicode symbol set 18N (text parsing method 83 and 1008)', async () => {
  for (const m of [83, 1008]) {
    const data = bytes(...SETUP, esc('(18N'), esc(`&t${m}P`), 'Gr\xc3\xbc\xc3\x9fe \xe2\x82\xac', esc('&t0P'), '\f', esc('E'));
    assert.equal((await pagesAndText(data)).text, 'Grüße €', `method ${m}`);
  }
});

test('PCL 5: display functions mode prints control codes and escape sequences up to Esc Z (IG 5-11)', async () => {
  const r = await inspect(bytes(...SETUP, esc('Y'), 'A\fB', esc('E'), esc('Z'), '\f', esc('E')), async (j) => ({
    pages: j.pages().length,
    glyphs: (await j.displayList(1)).marks.filter((m) => m.t === 'glyph').length,
  }));
  assert.equal(r.pages, 1);
  // A, B, Esc, E, Esc and Z print (the substitute font has no glyph for FF and Esc)
  assert.ok(r.glyphs >= 4, `${r.glyphs} glyphs`);
  // a CR prints and moves to the next line
  const lines = await inspect(bytes(...SETUP, esc('Y'), 'A\rB', esc('Z'), '\f'), async (j) => {
    const g = (await j.displayList(1)).marks.filter((m) => m.t === 'glyph');
    return g.map((m) => m.y);
  });
  // A, then B (CR has no glyph), then the Z of Esc Z
  assert.ok(lines[1] > lines[0], 'B is on the next line');
});

test('PCL 5: string macro IDs are kept apart from each other and from numeric IDs (IG A-2)', async () => {
  const define = (name, width) => [esc(`&n${name.length + 1}W`), `\x04${name}`, esc('&f0X'), esc(`*c${width}a30b0P`), esc('&f1X')];
  const data = bytes(...SETUP, ...define('A', 30), ...define('B', 90), esc('&f65y0X'), esc('*c150a30b0P'), esc('&f1X'),
    esc('*p300x300Y'), esc('&n2W'), '\x04A', esc('&f3X'), '\f', esc('E'));
  const r = await inspect(data, async (j) => {
    let id = null;
    for (let i = 0; i < j.commandCount(); i++) {
      const d = await j.commandDetail(i);
      if (d.view.key === '&fX' && d.fields.find((f) => f.name === 'Value')?.value.startsWith('3')) id = d.fields.find((f) => f.name === 'Macro ID')?.value;
    }
    return { width: (await j.displayList(1)).marks[0].w, id };
  });
  assert.equal(r.width, 60);
  assert.equal(r.id, '"A"');
});

test('PCL 5: a downloaded symbol set maps the codes of the selected font (IG 12-6 to 12-11)', async () => {
  // 99U: Unicode format, code 65 → U+005A
  const set = [esc('*c3189R'), esc('(f20W'), '\x00\x12\x0c\x75\x03\x01\x00\x41\x00\x41\x00\x00\x00\x00\x00\x00\x00\x00\x00\x5a'];
  const show = [esc('*p300x300Y'), esc('(99U'), 'A', '\f'];
  const r = await pagesAndText(bytes(...SETUP, ...set, ...show));
  assert.equal(r.text, 'Z');
  const diag = await inspect(bytes(...SETUP, ...set, ...show), (j) => j.diagnostics().map((d) => d.code));
  assert.ok(!diag.includes('unsupportedSymbolSet'));
  // a permanent set outlives a reset, a temporary one does not
  assert.equal((await pagesAndText(bytes(...SETUP, ...set, esc('*c5S'), esc('E'), ...show))).text, 'Z');
  assert.notEqual((await pagesAndText(bytes(...SETUP, ...set, esc('E'), ...show))).text, 'Z');
  // a deleted set is gone
  assert.notEqual((await pagesAndText(bytes(...SETUP, ...set, esc('*c2S'), ...show))).text, 'Z');
});

test('PCL 5: the graphics of PC-8 at control codes print where the codes are no control codes (IG 5-10)', async () => {
  assert.equal((await pagesAndText(bytes(...SETUP, esc('(10U'), esc('&p3X'), '\x14\x15\x1b', '\f', esc('E')))).text, '¶§←');
  assert.equal((await pagesAndText(bytes(...SETUP, esc('(10U'), '\x14\x15\x7fA', '\f', esc('E')))).text, '¶§⌂A');
  // in Roman-8 they stay unprinted
  assert.equal((await pagesAndText(bytes(...SETUP, esc('(8U'), '\x14\x15A', '\f', esc('E')))).text, 'A');
});

test('Inspector: a compression method set before Start Raster Graphics is shown (IG 13-12)', async () => {
  const data = bytes(...SETUP, esc('*b2M'), esc('*r8S'), esc('*r1A'), esc('*b2W'), '\x00\xff', esc('*rC'), esc('*r1A'), esc('*b1W'), '\xff', esc('*rC'), '\f', esc('E'));
  const methods = await inspect(data, async (j) => {
    const out = [];
    for (let i = 0; i < j.commandCount(); i++) {
      const d = await j.commandDetail(i);
      if (d.view.key === '*bW') out.push(d.fields.find((f) => f.name === 'Compression method')?.value.split(' ')[0]);
    }
    return out;
  });
  // End Raster Graphics returns to method 0
  assert.deepEqual(methods, ['2', '0']);
});

test('PCL 5: Define Logical Page sets the offset of the logical page (Esc&a#W)', async () => {
  const page = (left) => bytes(esc('E'), esc('&l2a0o0s1l0E'), esc('&a10W'), String.fromCharCode(left >> 8, left & 255), '\x01\x68\x00\x00\x0e\x10\x15\x18',
    esc('&a0L'), esc('&l0E'), esc('*p300x300Y'), esc('*c30a30b0P'), '\f', esc('E'));
  const x = (data) => inspect(data, async (j) => (await j.displayList(1)).marks[0].x);
  assert.equal((await x(page(1080))) - (await x(page(360))), 600);
  // a page size resets it
  const reset = bytes(esc('E'), esc('&a10W'), '\x04\x38\x01\x68\x00\x00\x0e\x10\x15\x18', esc('&l2A'), esc('&a0L'), esc('*p300x300Y'), esc('*c30a30b0P'), '\f');
  const plain = bytes(esc('E'), esc('&l2A'), esc('&a0L'), esc('*p300x300Y'), esc('*c30a30b0P'), '\f');
  assert.equal(await x(reset), await x(plain));
  // a wrong length is reported
  const bad = await inspect(bytes(esc('E'), esc('&a4W'), '\x00\x00\x00\x00', '\f'), (j) => j.diagnostics().map((d) => d.code));
  assert.ok(bad.includes('invalidData'));
});
