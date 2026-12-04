/**
 * Code page decoding tests.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decode, codePages } from '../../src/lib/codepages/index.js';

test('EBCDIC 273 umlauts', () => {
  // H e l l o space ü (0xD0 in 273) Ä (0x4A) ß (0xA1)
  assert.equal(decode(Uint8Array.of(0xc8, 0x85, 0x93, 0x93, 0x96, 0x40, 0xd0, 0x4a, 0xa1), 'ebcdic-273'), 'Hello üÄß');
});

test('EBCDIC 1141 has the euro sign', () => {
  assert.equal(decode(Uint8Array.of(0x9f), 'ebcdic-1141'), '€');
});

test('Windows-1252 and Latin 9', () => {
  assert.equal(decode(Uint8Array.of(0x80), 'windows-1252'), '€');
  assert.equal(decode(Uint8Array.of(0xa4), 'iso-8859-15'), '€');
});

test('list and unknown code page', () => {
  assert.equal(codePages().length, 6);
  assert.throws(() => decode(Uint8Array.of(1), 'nope'), RangeError);
});
