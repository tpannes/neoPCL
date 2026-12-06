/**
 * Language detection tests (research R3).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage } from '../../src/lib/detect.js';
import { bytes, UEL, pjl, esc, cmd } from '../helpers/pcl-builder.js';

const lang = (...p) => detectLanguage(bytes(...p)).language;

test('PCL 5 with and without PJL', () => {
  assert.equal(lang(UEL, pjl('ENTER LANGUAGE=PCL'), esc('E')), 'pcl5');
  assert.equal(lang(esc('E'), cmd('&l', 26, 'A'), 'text'), 'pcl5');
});

test('PCL XL', () => {
  assert.equal(lang(UEL, pjl('ENTER LANGUAGE=PCLXL')), 'pclxl');
  assert.equal(lang(') HP-PCL XL;3;0;\r\n'), 'pclxl');
  // big-endian and ASCII binding (XL20 §2.2): the ASCII one is reported by the PCL XL index
  assert.equal(lang('( HP-PCL XL;2;0;\r\n'), 'pclxl');
  assert.equal(lang("' HP-PCL XL;2;0;\r\n"), 'pclxl');
});

test('PostScript and PDF', () => {
  assert.equal(lang('%!PS-Adobe-3.0\n'), 'postscript');
  assert.equal(lang(UEL, pjl('ENTER LANGUAGE=POSTSCRIPT')), 'postscript');
  assert.equal(lang('%PDF-1.7\n'), 'pdf');
});

test('not PCL', () => {
  assert.equal(lang('just a text file\n'), 'unknown');
  assert.equal(lang(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2])), 'unknown');
});
