/**
 * Regressions in what the viewer shows of a job: problems found while pages are drawn, the text
 * encoding and the versions of PCL XL fonts, printer fonts of a page, previews of images without
 * dots, and the messages of the worker about problems.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { rasterImage } from '../../src/lib/render/previews.js';
import { xlSession, fontHeader, bitmapChar, brSegment } from '../helpers/pxl-builder.js';

/** @type {object[]} Messages of the worker, in order. */
const sent = [];
/** @type {Set<() => void>} Called after every message. */
const waiting = new Set();
let receive = null;
let nextId = 1;
globalThis.self = {
  addEventListener: (_type, handler) => { receive = handler; },
  postMessage: (message) => {
    sent.push(structuredClone(message));
    for (const check of [...waiting]) check();
  },
};
await import('../../src/viewer/worker/pcl-worker.js');

/**
 * Waits for a message of the worker.
 * @param {(m: object) => boolean} match True for the message.
 * @returns {Promise<object>} The first such message, also one already sent.
 */
const message = (match) => new Promise((resolve) => {
  const check = () => {
    const m = sent.find(match);
    if (!m) return;
    waiting.delete(check);
    resolve(m);
  };
  waiting.add(check);
  check();
});

/**
 * Sends a request to the worker.
 * @param {string} method Method.
 * @param {...any} args Arguments.
 * @returns {Promise<any>} The result.
 */
async function call(method, ...args) {
  const id = nextId++;
  receive({ data: { id, method, args, priority: 'normal' } });
  const m = await message((x) => x.id === id);
  assert.ok(m.ok, m.error?.message);
  return m.result;
}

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

const select = (w, name, symbolSet = 629) => w.attr('FontName', 'ubyte_array', name).attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', symbolSet).op('SetFont');
const text = (w, s) => w.attr('Point', 'sint16_xy', [500, 700]).op('SetCursor').attr('TextData', 'ubyte_array', s).attr('XSpacingData', 'uint16_array', Array(s.length).fill(60)).op('Text');
/** A bitmap font of 600 dpi with characters of 20 × 20 dots. */
const bitmapFont = (w, name, codes) => {
  w.font(name, fontHeader({ scaling: 'bitmap', symbolSet: 629, chars: codes.length, segments: [brSegment(600)] }));
  return w.chars(name, codes.map((code) => ({ code, data: bitmapChar({ left: 0, top: 20, width: 20, height: 20, rows: Array.from({ length: 20 }, () => Array(20).fill(1)) }) })));
};
/** Pages whose text has a wrong number of spacings and whose image is no JPEG. */
const PROBLEMS = (count) => xlSession((w) => {
  for (let n = 0; n < count; n++) {
    select(w.beginPage().colorSpace('eGray').source('brush', 0), 'Courier');
    w.attr('Point', 'sint16_xy', [500, 700]).op('SetCursor').attr('TextData', 'ubyte_array', 'HI').attr('XSpacingData', 'sint16_array', [60]).op('Text');
    w.image({ width: 8, height: 8, dest: [100, 100], compress: 'eJPEGCompression', rows: Uint8Array.of(1, 2, 3, 4) });
    w.endPage();
  }
});
const codesOf = (list) => list.map((d) => d.code).filter((c) => c !== 'fontSubstituted').sort();

// ------------------------------------------------------------------ problems found while drawing

test('drawing a page whose text was read before still reports its images', async () => {
  await inspect(PROBLEMS(1), async (j) => {
    await j.pageText(1);
    assert.deepEqual(codesOf(j.diagnostics()), ['xlAttribute']);
    await j.displayList(1);
    assert.deepEqual(codesOf(j.diagnostics()), ['jpegDecode', 'xlAttribute']);
    assert.deepEqual(j.diagnostics().map((d) => d.count), [1, 1, 1]);
  });
});

test('the worker sends the problems found while pages are drawn', async () => {
  const { jobId } = await call('open', new Blob([PROBLEMS(2)]), 'a.pcl', {});
  await message((m) => m.event === 'ready' && m.jobId === jobId);
  const list = await call('job.diagnostics', jobId);
  assert.deepEqual(codesOf(list), []);
  const events = () => sent.splice(0).filter((m) => m.event === 'diagnostic' && m.jobId === jobId);
  events();
  for (const [page, pages] of [[1, [1]], [2, [1, 2]]]) {
    await call('job.hitTest', jobId, page, 10, 10);
    const found = events();
    assert.deepEqual(codesOf(found.map((m) => m.diagnostic)), ['jpegDecode', 'xlAttribute'], `page ${page}`);
    // problems found again replace their entry in the list
    for (const m of found) list[m.index] = m.diagnostic;
    assert.deepEqual(list, await call('job.diagnostics', jobId));
    assert.deepEqual(list.filter((d) => d.code === 'jpegDecode')[0].pages, pages);
  }
  events();
  await call('job.hitTest', jobId, 1, 10, 10);
  assert.deepEqual(events(), []);
  await call('job.close', jobId);
});

// ------------------------------------------------------------------ fonts of PCL XL jobs

test('the text encodings of a PCL XL job are known before its pages are read', async () => {
  const data = xlSession((w) => {
    bitmapFont(w, 'Own', [65]);
    w.beginPage().colorSpace('eGray').source('brush', 0);
    text(select(w, 'Courier'), 'A');
    // without SymbolSet the one of the last font stays
    text(w.attr('FontName', 'ubyte_array', 'Arial').attr('CharSize', 'uint16', 100).op('SetFont'), 'A');
    text(select(w, 'Courier', 277), 'A');
    text(select(w, 'Own'), 'A');
    w.endPage();
  });
  await inspect(data, async (j) => {
    const facts = (list) => list.map((c) => [c.font, c.reason, c.symbolSet]).sort();
    const before = facts(await j.encodings());
    assert.deepEqual(before, [['Arial', 'symbolSet', '19U'], ['Courier', 'symbolSet', '19U'], ['Courier (277)', 'symbolSet', '8U'], ['Own', 'symbolSet', '19U']].sort());
    await j.pageText(1);
    assert.deepEqual(facts(await j.encodings()), before);
  });
});

test('a PCL XL font defined again has characters and pages of its own', async () => {
  const data = xlSession((w) => {
    bitmapFont(w, 'F1', [65]);
    w.beginPage();
    text(select(w, 'F1'), 'A').endPage();
    w.beginPage();
    w.attr('FontName', 'ubyte_array', 'F1').op('RemoveFont');
    bitmapFont(w, 'F1', [65, 66]);
    text(select(w, 'F1'), 'AB').endPage();
  });
  await inspect(data, (j) => {
    const [a, b] = j.summary().fonts;
    assert.deepEqual([a.characters, a.pages, b.characters, b.pages], [1, [1], 2, [2]]);
    assert.ok(b.bytes > a.bytes);
    assert.deepEqual([1, 2].map((n) => j.pageDetails(n).fonts.length), [1, 1]);
  });
});

test('page details list the printer fonts a PCL XL page selects', async () => {
  const data = xlSession((w) => {
    w.beginPage();
    text(select(w, 'Arial           Bd'), 'A').endPage();
    w.beginPage();
    text(select(w, 'Courier'), 'A').endPage();
  });
  await inspect(data, (j) => {
    const [one, two] = [1, 2].map((n) => j.pageDetails(n));
    assert.deepEqual([one.fonts, two.fonts], [[], []]);
    assert.deepEqual(one.printerFonts.map((f) => [f.typeface, f.bold, f.spacing, f.symbolSet]), [['Arial           Bd', true, 'proportional', '19U']]);
    assert.deepEqual(two.printerFonts.map((f) => [f.typeface, f.bold, f.spacing]), [['Courier', false, 'fixed']]);
  });
});

test('an image without rows or columns has no preview', () => {
  const image = (width, height) => ({ width, height, kind: 'rgb', stride: width * 3, data: new Uint8Array(width * height * 3), palette: [] });
  assert.equal(rasterImage(image(0, 0)), null);
  assert.equal(rasterImage(image(0, 5)), null);
  assert.equal(rasterImage(image(5, 0)), null);
  assert.deepEqual([rasterImage(image(2, 3)).width, rasterImage(image(2, 3)).height], [2, 3]);
});

// ------------------------------------------------------------------ interface language

test('labels for screen readers follow the interface language', () => {
  const src = new URL('../../src/viewer/', import.meta.url);
  const files = readdirSync(src, { recursive: true }).map(String).filter((f) => f.endsWith('.js'));
  const fixed = files.flatMap((f) => readFileSync(new URL(f, src), 'utf8').split('\n')
    // a label with a fixed text key, set once when the element is made
    .filter((line) => /'aria-label': t\('[^']+'\)/.test(line) && !line.includes('data-i18n-attr')).map((line) => `${f}: ${line.trim()}`));
  assert.deepEqual(fixed, []);
});
