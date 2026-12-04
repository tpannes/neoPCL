/** Text that reads alike (badly) in every candidate falls back to EBCDIC 1141 (FR-071). */
import { job, papyrusText } from '../../helpers/pcl-builder.js';

/** Byte → itself, so the "text" below is printed as these codes. */
const identity = Uint16Array.from({ length: 256 }, (_, i) => i);
const codes = (list) => String.fromCharCode(...list);

export const description = 'symbol-like codes that are text in no candidate use the EBCDIC 1141 default';
export const bytes = job(papyrusText(1, 1024, [
  codes([0xb0, 0xb1, 0xb2, 0xb3, 0xb4, 0xb5]), codes([0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xbb]), codes([0xbc, 0xbd, 0xbe, 0xbf, 0xb0, 0xb1]),
], identity, { name: 'SYMBOLS' }), '\f');
export const expect = {
  pages: 1,
  encodings: [{ font: 'SYMBOLS', codePage: 'ebcdic-1141', reason: 'default' }],
};
