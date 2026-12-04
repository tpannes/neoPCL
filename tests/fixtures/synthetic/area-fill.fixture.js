/** Rectangular area fill: black, white, shading (IG chapter 14). */
import { job, cmd } from '../../helpers/pcl-builder.js';

export const description = 'black rectangle, white rectangle cut into it, 50 % shading';
export const bytes = job(
  cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 600, 'a', 600, 'b', 0, 'P'), // 2 × 2 inch black
  cmd('*p', 150, 'x', 150, 'Y'), cmd('*c', 150, 'a', 150, 'b', 1, 'P'), // white square inside
  cmd('*p', 900, 'x', 0, 'Y'), cmd('*c', 300, 'a', 300, 'b', 50, 'g', 2, 'P'), // shading 50 % (→ 45 %)
  '\f',
);
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 142 + 100, y: 300 + 100, rgb: [0, 0, 0] },
    { page: 1, x: 142 + 400, y: 300 + 400, rgb: [255, 255, 255] },
    { page: 1, x: 142 + 1100, y: 300 + 1100, rgb: [0, 0, 0] },
  ],
  // shading: average gray (rendered at 1/8 scale, shading is drawn as its density)
  gray: [{ page: 1, x: 142 + 1900, y: 300 + 300, min: 120, max: 160 }],
};
