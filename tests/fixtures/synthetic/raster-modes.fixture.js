/** Raster graphics compression methods 0, 1, 2, 3 (IG chapter 15). */
import { job, cmd, bytes as b, withData } from '../../helpers/pcl-builder.js';

const row = (m, data) => b(cmd('*b', m, 'M'), withData('*b', 'W', Uint8Array.from(data)));
export const description = 'each method draws an 8-dot black run at its own row';
export const bytes = job(
  cmd('*t', 600, 'R'), cmd('*p', 0, 'x', 0, 'Y'), cmd('*r', 1, 'A'),
  row(0, [0xff, 0x00]), // row 0: method 0
  row(1, [0, 0xff, 0, 0x00]), // row 1: method 1 (1×FF, 1×00)
  row(2, [0xff, 0x00, 0x00]), // row 2: method 2 (repeat 00 twice? control FF = -1 → 2× next byte 00) → white
  row(2, [0x01, 0x00, 0xff]), // row 3: method 2 literal 00 FF → dots 8–15 black
  row(3, [0x00, 0xf0]), // row 4: method 3 delta: replace byte 0 of the seed (00 FF) with F0 → F0 FF
  cmd('*r', 'C'), '\f',
);
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 142 + 3, y: 300 + 0, rgb: [0, 0, 0] },
    { page: 1, x: 142 + 10, y: 300 + 0, rgb: [255, 255, 255] },
    { page: 1, x: 142 + 3, y: 300 + 1, rgb: [0, 0, 0] },
    { page: 1, x: 142 + 3, y: 300 + 2, rgb: [255, 255, 255] },
    { page: 1, x: 142 + 10, y: 300 + 3, rgb: [0, 0, 0] },
    { page: 1, x: 142 + 3, y: 300 + 3, rgb: [255, 255, 255] },
    { page: 1, x: 142 + 2, y: 300 + 4, rgb: [0, 0, 0] },
    { page: 1, x: 142 + 6, y: 300 + 4, rgb: [255, 255, 255] },
    { page: 1, x: 142 + 12, y: 300 + 4, rgb: [0, 0, 0] },
  ],
};
