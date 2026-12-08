/**
 * Tests of the PCL XL part of the index pass (research X3, X4): rows with exact offsets,
 * page entries per BeginPage/EndPage, mixed PCL 5 / PCL XL jobs in job order, the ASCII binding,
 * and session resources in the store.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex } from '../../src/lib/pcl/index-builder.js';
import { fromBytes } from '../../src/lib/io/byte-source.js';
import { KIND_NAMES } from '../../src/lib/pcl/command-index.js';
import { patternVersion } from '../../src/lib/pclxl/xl-index.js';
import { XlWriter, xlHeader, xlJob, xlSession, fontHeader, brSegment, bitmapChar } from '../helpers/pxl-builder.js';
import { bytes as cat, UEL, pjl, esc, cmd } from '../helpers/pcl-builder.js';

/**
 * Builds the index of bytes.
 * @param {Uint8Array} b Job.
 * @param {number} [sliceSize] Slice size.
 * @returns {Promise<object>} Index.
 */
const index = (b, sliceSize) => buildIndex(fromBytes(b, 'test.pxl'), { sliceSize });

/**
 * Rows of an index as {kind, offset, length}.
 * @param {object} ix Index.
 * @returns {object[]} Rows.
 */
const rows = (ix) => Array.from({ length: ix.commands.length }, (_, r) => ix.commands.row(r));

test('rows xlheader, xlop and xldata cover every byte with exact offsets', async () => {
  const b = xlSession((w) => {
    w.beginPage({ size: 'eA4Paper' }).source('brush', 128).rect([100, 100, 600, 400]);
    w.attr('StreamDataLength', 'uint32', 3).op('ReadStream').data([1, 2, 3]).endPage();
  });
  const ix = await index(b);
  const list = rows(ix);
  let at = 0;
  for (const r of list) {
    assert.equal(r.offset, at, `row ${r.row} (${r.kind})`);
    at += r.length;
  }
  assert.equal(at, b.length);
  const kinds = list.map((r) => r.kind);
  assert.ok(kinds.includes('xlheader'));
  const header = list.find((r) => r.kind === 'xlheader');
  assert.equal(header.value, 30);
  const data = list.find((r) => r.kind === 'xldata');
  assert.equal(data.value, 3);
  assert.equal(list.filter((r) => r.kind === 'xlop').length, 9);
  assert.deepEqual(ix.diagnostics.list(), []);
});

test('pages per BeginPage/EndPage with language, size, orientation, duplex and copies', async () => {
  const b = xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper', orientation: 'eLandscapeOrientation' }).endPage(2);
    w.beginPage({ size: 'eA4Paper', duplex: 'eDuplexVerticalBinding', side: 'eFrontMediaSide' }).endPage();
    w.beginPage({ size: [5, 7] }).endPage();
    w.beginPage({ size: 'A5' }).endPage();
  });
  const ix = await index(b);
  assert.equal(ix.pages.length, 4);
  const [p1, p2, p3, p4] = ix.pages;
  assert.equal(p1.language, 'pclxl');
  assert.equal(p1.pageSize, 2);
  assert.equal(p1.orientation, 1);
  assert.equal(p1.copies, 2);
  assert.equal(p2.pageSize, 26);
  assert.equal(p2.duplex, 1);
  assert.equal(p2.side, 1);
  assert.equal(p3.pageSize, 0);
  assert.deepEqual(p3.size, { width: 5 * 7200, length: 7 * 7200 });
  assert.equal(p4.pageSize, 25);
  assert.equal(p1.xl.binding, 'binary-low');
  assert.deepEqual(p1.xl.units, [600, 600]);
  // page rows carry the page number
  const r = ix.commands.rowAt(p2.start);
  assert.equal(ix.commands.page[r], 2);
  assert.equal(ix.commands.offset[r], p2.start);
});

test('mixed job PCL 5 → PCL XL → PCL 5 has its pages in job order', async () => {
  const w = new XlWriter();
  w.beginSession().openDataSource().beginPage().endPage().beginPage().endPage().op('CloseDataSource').op('EndSession');
  const b = cat(
    UEL, pjl('JOB'), pjl('ENTER LANGUAGE=PCL'), esc('E'), 'page one', '\f',
    UEL, pjl('ENTER LANGUAGE=PCLXL'), xlHeader(), w.bytes(),
    UEL, pjl('ENTER LANGUAGE=PCL'), esc('E'), cmd('&l', 26, 'A'), 'page four', '\f', UEL,
  );
  for (const slice of [b.length + 1, 7]) {
    const ix = await index(b, slice);
    assert.deepEqual(ix.pages.map((p) => p.language ?? 'pcl5'), ['pcl5', 'pclxl', 'pclxl', 'pcl5'], `slice ${slice}`);
    assert.deepEqual(ix.pages.map((p) => p.number), [1, 2, 3, 4]);
    assert.ok(ix.pages[3].start >= ix.pages[2].end);
    assert.equal(ix.xlStreams.length, 1);
  }
});

test('the ASCII binding gives a header row, one foreign row and unsupportedBinding', async () => {
  const b = cat(UEL, pjl('ENTER LANGUAGE=PCLXL'), xlHeader({ binding: "'" }), 'BeginSession\n', UEL);
  const ix = await index(b);
  const kinds = rows(ix).map((r) => r.kind);
  assert.ok(kinds.includes('xlheader'));
  assert.equal(kinds.filter((k) => k === 'foreign').length, 1);
  assert.ok(ix.diagnostics.list().some((d) => d.code === 'unsupportedBinding'));
  assert.equal(ix.pages.length, 0);
});

test('unknown tags and attributes are reported with offsets', async () => {
  const w = new XlWriter();
  w.beginSession().beginPage().raw(0xc7).op(0x8d).attr(200, 'ubyte', 1).op('NewPath').endPage().op('EndSession');
  const ix = await index(xlJob(w));
  const codes = ix.diagnostics.list().map((d) => d.code);
  assert.equal(codes.filter((c) => c === 'unknownXlTag').length, 3);
  assert.ok(KIND_NAMES.includes('xlop'));
});

test('missing and illegal attributes are reported with App. K names', async () => {
  const w = new XlWriter();
  w.beginSession().beginPage().op('SetCursor').attr('Point', 'uint16_xy', [1, 1]).op('BeginPage').endPage().op('EndSession');
  const ix = await index(xlJob(w));
  const msgs = ix.diagnostics.list().filter((d) => d.code === 'xlAttribute').map((d) => d.message);
  assert.ok(msgs.some((m) => m.startsWith('MissingAttribute: SetCursor needs Point')));
  assert.ok(msgs.some((m) => m.startsWith('IllegalAttribute: Point is not an attribute of BeginPage')));
});

test('fonts, characters, patterns and streams are session resources in the store', async () => {
  const header = fontHeader({ scaling: 'bitmap', segments: [brSegment(300)] });
  const ch = bitmapChar({ left: 0, top: 10, width: 8, height: 10, rows: [] });
  const w = new XlWriter();
  w.beginSession().openDataSource();
  w.font('Test            ', header).chars('Test            ', [{ code: 65, data: ch }]);
  w.attr('StreamName', 'ubyte_array', 'S1').op('BeginStream').attr('StreamDataLength', 'uint32', 2).op('ReadStream').data([0x61, 0x60]).op('EndStream');
  w.beginPage().attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit')
    .attr('SourceWidth', 'uint16', 1).attr('SourceHeight', 'uint16', 1).attr('DestinationSize', 'uint16_xy', [10, 10])
    .attr('PatternDefineID', 'sint16', 7).attr('PatternPersistence', 'ubyte', 'eSessionPattern').op('BeginRastPattern')
    .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 1).attr('CompressMode', 'ubyte', 0).op('ReadRastPattern').data([0, 0, 0, 0])
    .op('EndRastPattern').endPage();
  w.beginPage().endPage();
  const endSession = w.out.length;
  w.op('EndSession');
  const b = xlJob(w);
  const ix = await index(b);
  const p2 = ix.pages[1];
  assert.equal(ix.store.get('xlfont', 'Test            ', p2.start).header.length, header.length);
  assert.ok(ix.store.get('xlchar', 'Test            \u000065', p2.start));
  assert.deepEqual(Array.from(ix.store.get('xlstream', 'S1', p2.start).data), [0x61, 0x60]);
  assert.equal(patternVersion(ix.store, 7, p2.start).value.blocks.length, 1);
  // all end with the session
  const after = b.length - (w.out.length - endSession) + 1;
  assert.equal(ix.store.get('xlfont', 'Test            ', after + 100), null);
  assert.equal(ix.diagnostics.list().length, 0, JSON.stringify(ix.diagnostics.list()));
});
