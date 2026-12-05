/** Print direction (IG 7-12, `Esc&a#P`): rules rotate with the coordinate system on the same page. */
import { job, cmd, esc } from '../../helpers/pcl-builder.js';

// A4 portrait at 600 dpi: logical page 4676 × 7014 dots, 142 dots from the left paper edge;
// the rule is 600 × 300 dots.
export const description = 'a 1 × 0.5 inch rule at 90° starts at the lower left corner, at 270° at the upper right';
export const bytes = job(
  cmd('&a', 90, 'P'), cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 300, 'a', 150, 'b', 0, 'P'), '\f',
  esc('E'), cmd('&a', 270, 'P'), cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 300, 'a', 150, 'b', 0, 'P'), '\f',
);
export const expect = {
  pages: 2,
  errors: 0,
  pixels: [
    // 90°: X runs up from the bottom edge, Y to the right
    { page: 1, x: 142 + 150, y: 7014 - 300, rgb: [0, 0, 0] },
    { page: 1, x: 142 + 450, y: 7014 - 300, rgb: [255, 255, 255] },
    { page: 1, x: 142 + 150, y: 7014 - 900, rgb: [255, 255, 255] },
    // 270°: X runs down from the top edge, Y to the left
    { page: 2, x: 142 + 4676 - 150, y: 300, rgb: [0, 0, 0] },
    { page: 2, x: 142 + 4676 - 450, y: 300, rgb: [255, 255, 255] },
    { page: 2, x: 142 + 4676 - 150, y: 900, rgb: [255, 255, 255] },
  ],
};
