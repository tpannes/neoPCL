/**
 * Tests of the PCL XL binary scanner (XL20 §2, App. D): stream headers, every data type in both
 * byte orders, attribute IDs, embedded data, white space, unknown tags and resuming across
 * slice boundaries.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XlScanner, scanAll } from '../../src/lib/pclxl/scanner.js';
import { XlWriter, xlHeader } from '../helpers/pxl-builder.js';
import { bytes as cat, UEL } from '../helpers/pcl-builder.js';

/**
 * Scans bytes split into slices of a given size, carrying unused bytes like the index builder.
 * @param {Uint8Array} b Bytes.
 * @param {number} slice Slice size.
 * @param {object} [o] Scanner options.
 * @returns {{events: object[], exit: string|undefined, exitAt: number}} Result.
 */
function scanSliced(b, slice, o = {}) {
  const events = [];
  const sc = new XlScanner((e) => events.push({ ...e, data: e.data ? Array.from(e.data) : e.data }), o);
  let pos = 0;
  let carry = new Uint8Array(0);
  let skip = 0;
  for (;;) {
    const chunk = b.subarray(pos, pos + slice);
    const base = pos - carry.length;
    const buf = cat(carry, chunk);
    pos += chunk.length;
    const final = pos >= b.length;
    let i = 0;
    if (skip) {
      const k = Math.min(skip, buf.length);
      skip -= k;
      i = k;
    }
    let used = buf.length;
    if (i < buf.length) {
      const r = sc.scan(buf, base, i, final);
      if (r.exit) return { events, exit: r.exit, exitAt: base + r.pos };
      if (r.skip) skip = r.skip;
      used = r.pos === -1 ? i : r.pos;
    }
    carry = buf.slice(used);
    if (final && (carry.length === 0 || used === 0)) return { events, exit: undefined, exitAt: -1 };
  }
}

test('stream headers: all three bindings, class and revision', () => {
  for (const [ch, binding] of [['(', 'binary-high'], [')', 'binary-low'], ["'", 'ascii']]) {
    const events = [];
    const sc = new XlScanner((e) => events.push(e));
    const b = cat(xlHeader({ binding: ch, cls: '2;1' }), Uint8Array.of(0x41));
    const r = sc.scan(b, 0, 0, true);
    assert.equal(events[0].kind, 'xlheader');
    assert.equal(events[0].binding, binding);
    assert.equal(events[0].protocolClass, 2);
    assert.equal(events[0].revision, 1);
    if (binding === 'ascii') assert.equal(r.exit, 'foreign');
    else assert.equal(events[1].kind, 'xlop');
  }
});

test('a malformed header is reported and the rest is foreign', () => {
  const events = [];
  const sc = new XlScanner((e) => events.push(e));
  const r = sc.scan(cat('X HP-PCL ZZ\n', Uint8Array.of(0x41)), 0, 0, true);
  assert.equal(r.exit, 'foreign');
  assert.equal(events[0].kind, 'xlheader');
  assert.equal(events[0].binding, undefined);
});

test('every data type decodes in both byte orders', () => {
  const values = [
    ['ubyte', 200], ['uint16', 60000], ['uint32', 4000000000], ['sint16', -1234], ['sint32', -100000], ['real32', 1.5],
    ['ubyte_array', [1, 2, 3]], ['uint16_array', [1, 65535]], ['uint32_array', [7, 70000]], ['sint16_array', [-1, 2]],
    ['sint32_array', [-70000]], ['real32_array', [0.25, -2]],
    ['ubyte_xy', [1, 2]], ['uint16_xy', [600, 601]], ['uint32_xy', [1, 2]], ['sint16_xy', [-5, 5]], ['sint32_xy', [-9, 9]], ['real32_xy', [0.5, 2.5]],
    ['ubyte_box', [1, 2, 3, 4]], ['uint16_box', [10, 20, 30, 40]], ['uint32_box', [1, 2, 3, 4]], ['sint16_box', [-1, -2, 3, 4]],
    ['sint32_box', [-1, 2, -3, 4]], ['real32_box', [0.5, 1, 1.5, 2]],
  ];
  for (const le of [true, false]) {
    const w = new XlWriter({ littleEndian: le });
    for (const [type, v] of values) w.attr('PageCopies', type, v);
    w.op('EndPage');
    const ev = scanAll(w.bytes(), 0, { littleEndian: le });
    assert.equal(ev.length, 1);
    assert.equal(ev[0].kind, 'xlop');
    assert.equal(ev[0].tag, 0x44);
    const got = ev[0].attrs.map((a) => (a.value instanceof Uint8Array ? Array.from(a.value) : a.value));
    assert.deepEqual(got, values.map(([, v]) => v), `littleEndian=${le}`);
  }
});

test('one- and two-byte attribute IDs, and long arrays with a uint16 count', () => {
  const w = new XlWriter();
  w.attr('PageCopies', 'uint16', 3).attr('Measure', 'ubyte', 0, true).attr('TextData', 'ubyte_array', 'x'.repeat(300)).op('Text');
  const [op] = scanAll(w.bytes(), 0, { littleEndian: true });
  assert.deepEqual(op.attrs.map((a) => a.id), [49, 134, 171]);
  assert.equal(op.attrs[2].value.length, 300);
});

test('embedded data in both forms, white space, offsets and sizes cover every byte', () => {
  const w = new XlWriter();
  w.raw(0x20, 0x0a).attr('StreamDataLength', 'uint32', 3).op('ReadStream').data([1, 2, 3]);
  w.raw(0x00).op('PushGS').data(new Uint8Array(300));
  const b = w.bytes();
  const ev = scanAll(b, 100, { littleEndian: true });
  assert.deepEqual(ev.map((e) => e.kind), ['xlop', 'xldata', 'xlop', 'xldata']);
  assert.equal(ev[0].offset, 100);
  assert.equal(ev[1].dataLength, 3);
  assert.deepEqual(Array.from(ev[1].data), [1, 2, 3]);
  assert.equal(ev[3].dataLength, 300);
  assert.equal(ev[3].offset - 100 + ev[3].length, b.length);
  let at = 100;
  for (const e of ev) {
    assert.equal(e.offset, at);
    at += e.length;
  }
});

test('unknown tags are reported with offset and scanning continues', () => {
  const w = new XlWriter();
  w.op('PushGS').raw(0xc6).op('PopGS').attr('PageCopies', 'uint16', 1).raw(0x41 - 1 + 0x80 + 0x3e).op('EndPage');
  const ev = scanAll(w.bytes(), 0, { littleEndian: true });
  assert.equal(ev[0].tag, 0x61);
  assert.equal(ev[1].kind, 'xlunknown');
  assert.equal(ev[1].offset, 1);
  assert.equal(ev[2].tag, 0x60);
  assert.equal(ev.at(-1).tag, 0x44);
});

test('a value without attribute ID is reported and the next tag is read', () => {
  const w = new XlWriter();
  w.value('ubyte', 1).op('NewPath');
  const ev = scanAll(w.bytes(), 0, { littleEndian: true });
  assert.deepEqual(ev.map((e) => e.kind), ['xlunknown', 'xlop']);
  assert.equal(ev[1].tag, 0x85);
});

test('the UEL ends the stream only where a tag is expected', () => {
  const w = new XlWriter();
  w.op('ReadStream').data(UEL).op('EndSession');
  const b = cat(xlHeader(), w.bytes(), UEL, 'more');
  const r = scanSliced(b, 1 << 20);
  assert.equal(r.exit, 'uel');
  assert.equal(r.exitAt, b.length - UEL.length - 4);
  assert.deepEqual(r.events.map((e) => e.kind), ['xlheader', 'xlop', 'xldata', 'xlop']);
});

test('scanning split at every byte boundary gives the same rows', () => {
  const w = new XlWriter({ littleEndian: false });
  w.beginSession().openDataSource().beginPage({ size: 'eLetterPaper' });
  w.attr('TextData', 'ubyte_array', 'Hello').op('Text').op('ReadStream').data(new Uint8Array(40).fill(7));
  w.raw(0x20).endPage().op('EndSession');
  const b = cat(xlHeader({ littleEndian: false }), w.bytes());
  const whole = scanSliced(b, b.length + 1, { needData: () => true });
  for (let s = 1; s < 24; s++) {
    const part = scanSliced(b, s, { needData: () => true });
    assert.deepEqual(part.events, whole.events, `slice ${s}`);
  }
});

test('large unneeded data is skipped across slices', () => {
  const w = new XlWriter();
  w.op('ReadImage').data(new Uint8Array(5000)).op('EndImage');
  const b = cat(xlHeader(), w.bytes());
  const r = scanSliced(b, 1000);
  assert.deepEqual(r.events.map((e) => e.kind), ['xlheader', 'xlop', 'xldata', 'xlop']);
  assert.equal(r.events[2].data, null);
  assert.equal(r.events[2].dataLength, 5000);
});

test('data truncated by the end of the job', () => {
  const w = new XlWriter();
  w.op('ReadImage').raw(0xfb, 10, 1, 2, 3);
  const ev = scanAll(w.bytes(), 0, { littleEndian: true });
  assert.equal(ev[1].kind, 'xldata');
  assert.equal(ev[1].truncated, true);
  assert.equal(ev[1].data.length, 3);
});
