/**
 * Tokenizer tests (IG chapter 4, escape sequence syntax; research R2).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tokenizer, parseValue } from '../../src/lib/pcl/tokenizer.js';
import { bytes, cmd, esc, withData, UEL, pjl } from '../helpers/pcl-builder.js';

/**
 * Tokenizes bytes, optionally in slices of a given size.
 * @param {Uint8Array} data Bytes.
 * @param {number} [slice] Slice size.
 * @returns {object[]} Copies of the tokens.
 */
function tokens(data, slice = data.length) {
  const out = [];
  const tk = new Tokenizer((t) => out.push({ ...t, name: t.entry?.name ?? null, entry: undefined, bytes: undefined, data: t.data ? [...t.data] : t.data }));
  let carry = new Uint8Array(0);
  for (let pos = 0; pos < data.length; pos += slice) {
    const chunk = data.subarray(pos, Math.min(data.length, pos + slice));
    const buf = bytes(carry, chunk);
    const final = pos + slice >= data.length;
    const used = tk.feed(buf, pos - carry.length, final);
    carry = buf.slice(used);
  }
  tk.finish(data.length);
  return out;
}

/**
 * Checks that the tokens cover every byte exactly once.
 * @param {object[]} ts Tokens.
 * @param {number} size Job size.
 * @returns {void}
 */
function assertCoverage(ts, size) {
  let pos = 0;
  for (const t of ts) {
    assert.equal(t.offset, pos, `gap or overlap at ${pos} (${t.kind})`);
    pos += t.length;
  }
  assert.equal(pos, size);
}

test('two-character sequences and control codes', () => {
  const d = bytes(esc('E'), esc('9'), '\r\n\f\x0e\x0f');
  const ts = tokens(d);
  assert.deepEqual(ts.map((t) => t.kind), ['esc2', 'esc2', 'control', 'control', 'control', 'control', 'control']);
  assert.equal(ts[0].char, 'E');
  assert.equal(ts[1].name, 'Clear Horizontal Margins');
  assert.deepEqual(ts.slice(2).map((t) => t.byte), [13, 10, 12, 14, 15]);
  assertCoverage(ts, d.length);
});

test('combined sequence is split into parts', () => {
  const d = bytes(cmd('&l', 1, 'o', 26, 'a', 0, 'E'));
  const ts = tokens(d);
  assert.deepEqual(ts.map((t) => `${t.param}${t.group}${t.term}:${t.value}`), ['&lO:1', '&lA:26', '&lE:0']);
  assert.ok(ts.every((t) => t.combined));
  assert.equal(ts[0].name, 'Orientation');
  assertCoverage(ts, d.length);
});

test('value fields with sign and decimals', () => {
  assert.equal(parseValue('+12.5'), 12.5);
  assert.equal(parseValue('-3'), -3);
  assert.equal(parseValue(''), 0);
  const ts = tokens(bytes(cmd('*p', '+120', 'X'), cmd('&l', '6.25', 'C')));
  assert.equal(ts[0].value, 120);
  assert.equal(ts[0].signed, true);
  assert.equal(ts[1].value, 6.25);
});

test('spaces before the number of a value field are skipped', () => {
  const d = bytes(`${'\x1b'}*p 100X`, `${'\x1b'}*p- 5Y`, 'A');
  const ts = tokens(d);
  assert.deepEqual(ts.map((t) => t.kind), ['param', 'param', 'text']);
  assert.deepEqual(ts.slice(0, 2).map((t) => `${t.term}:${t.value}:${t.signed}`), ['X:100:false', 'Y:-5:true']);
  assertCoverage(ts, d.length);
  // trailing spaces are stripped, and a "/" ends the field (IG 4-4, examples)
  for (const [field, value] of [['1 ', 1], [' 009 ', 9], ['4./25', 4], ['4.75', 4.75]]) {
    const [t] = tokens(bytes(`${'\x1b'}*p${field}X`));
    assert.deepEqual([t.kind, t.term, t.value], ['param', 'X', value], field);
  }
});

test('Define Logical Page and Palette Configuration carry data blocks', () => {
  const d = bytes(withData('&a', 'W', new Uint8Array([0x1b, 0x45, 0x41, 0x42])), withData('*d', 'W', new Uint8Array(6).fill(0x41)), 'Z');
  const ts = tokens(d);
  assert.deepEqual(ts.map((t) => `${t.kind}:${t.name}`), ['param:Define Logical Page', 'param:Palette Configuration', 'text:Text']);
  assertCoverage(ts, d.length);
});

test('data blocks are skipped by count', () => {
  const d = bytes(withData('*b', 'W', new Uint8Array([0x1b, 0x45, 0x0c])), 'A');
  const ts = tokens(d);
  assert.deepEqual(ts.map((t) => t.kind), ['param', 'text']);
  assert.equal(ts[0].dataLength, 3);
  assertCoverage(ts, d.length);
});

test('data block beyond the end of the file is truncated', () => {
  const d = bytes(cmd('*b', 100, 'W'), 'abc');
  const ts = tokens(d);
  assert.equal(ts.length, 1);
  assert.equal(ts[0].truncated, true);
  assertCoverage(ts, d.length);
});

test('needed data blocks are delivered whole', () => {
  const header = new Uint8Array(64).fill(7);
  const ts = tokens(bytes(withData(')s', 'W', header)));
  assert.equal(ts[0].data.length, 64);
});

test('UEL and PJL lines', () => {
  const d = bytes(UEL, pjl('JOB NAME="x"'), pjl('ENTER LANGUAGE=PCL'), esc('E'));
  const ts = tokens(d);
  assert.deepEqual(ts.map((t) => t.kind), ['uel', 'pjl', 'pjl', 'esc2']);
  assert.equal(ts[1].text, '@PJL JOB NAME="x"');
  assertCoverage(ts, d.length);
});

test('printable runs', () => {
  const ts = tokens(bytes('Hello', esc('E'), 'World'));
  assert.deepEqual(ts.map((t) => [t.kind, t.length]), [['text', 5], ['esc2', 2], ['text', 5]]);
});

test('unknown sequences are delimited by syntax', () => {
  const d = bytes(cmd('&~', 5, 'Q'), 'X');
  const ts = tokens(d);
  assert.equal(ts[0].length, 5);
  assert.equal(ts[0].name, null);
  assert.equal(ts[1].kind, 'text');
  assertCoverage(ts, d.length);
});

test('sequences split across slice boundaries give the same tokens', () => {
  const d = bytes(UEL, pjl('JOB'), esc('E'), cmd('&l', 1, 'o', 26, 'A'), withData('*b', 'W', new Uint8Array(50)),
    withData(')s', 'W', new Uint8Array(64)), 'text\r\n', cmd('*p', 300, 'x', 400, 'Y'), '\f', esc('E'), UEL);
  const whole = tokens(d).map((t) => [t.kind, t.offset, t.length]);
  for (const slice of [1, 2, 3, 7, 16, 33]) {
    assert.deepEqual(tokens(d, slice).map((t) => [t.kind, t.offset, t.length]), whole, `slice ${slice}`);
  }
});
