/** Selection by characteristics among bitmap soft fonts (IG 9-2 priority). */
import { job, cmd, softFont, block } from '../../helpers/pcl-builder.js';

// font 1: Roman-8, proportional, 12 pt, glyph 10 × 10; font 2: PC-8, proportional, 12 pt, glyph 20 × 20;
// font 3: Roman-8, proportional, 12 pt, bold (weight 3), glyph 30 × 30
const h = (o) => ({ height: 200, spacing: 1, ...o }); // height 200 quarter dots at 300 dpi = 12 pt
export const description = 'symbol set, then stroke weight decide between three fonts';
export const bytes = job(
  softFont(1, h({ symbolSet: 277 }), { 65: block(10, 10) }),
  softFont(2, h({ symbolSet: 341 }), { 65: block(20, 20) }),
  softFont(3, h({ symbolSet: 277, weight: 3 }), { 65: block(30, 30) }),
  cmd('(', 10, 'U'), cmd('(s', 1, 'p', 12, 'v', 0, 'b', 0, 'T'), cmd('*p', 0, 'x', 600, 'Y'), 'A',
  cmd('(', 8, 'U'), cmd('*p', 300, 'x', 600, 'Y'), 'A',
  cmd('(s', 3, 'B'), cmd('*p', 600, 'x', 600, 'Y'), 'A', '\f',
);
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    // PC-8 font: 20 dots at 300 dpi = 40 device dots high
    { page: 1, x: 142 + 30, y: 1500 - 30, rgb: [0, 0, 0] },
    // Roman-8 medium: 10 dots = 20 device dots
    { page: 1, x: 142 + 600 + 10, y: 1500 - 10, rgb: [0, 0, 0] },
    { page: 1, x: 142 + 600 + 10, y: 1500 - 30, rgb: [255, 255, 255] },
    // Roman-8 bold: 30 dots = 60 device dots
    { page: 1, x: 142 + 1200 + 10, y: 1500 - 50, rgb: [0, 0, 0] },
  ],
};
