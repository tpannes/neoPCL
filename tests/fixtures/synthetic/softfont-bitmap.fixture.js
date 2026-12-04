/** Bitmap soft font format 0 at 300 dpi, scaled to the 600 dpi device (IG chapter 10, 11). */
import { job, cmd, softFont, block } from '../../helpers/pcl-builder.js';

export const description = 'a 300 dpi glyph is drawn twice as large on the 600 dpi device';
export const bytes = job(
  softFont(5, { format: 0 }, { 66: { ...block(10, 20), deltaX: 48 } }),
  cmd('(', 5, 'X'), cmd('*p', 300, 'x', 300, 'Y'), 'BB', '\f',
);
export const expect = {
  pages: 1,
  errors: 0,
  // *p300Y = 1 inch below the top margin (0.5 in) → baseline at 900 dots; glyph 20 dots high at 300 dpi
  // = 40 device dots above the baseline. X: 1 inch + logical page offset (A4: 142 dots).
  pixels: [
    { page: 1, x: 742 + 5, y: 900 - 10, rgb: [0, 0, 0] },
    { page: 1, x: 742 + 24 + 5, y: 900 - 10, rgb: [0, 0, 0] }, // second glyph after 48 quarter dots = 12 dots @300 = 24
    { page: 1, x: 742 + 21, y: 900 - 10, rgb: [255, 255, 255] }, // gap between the glyphs
  ],
};
