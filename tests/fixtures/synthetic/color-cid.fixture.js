/** PCL 5c simple color and palette selection (Color TRM chapter 2, 3). */
import { job, cmd } from '../../helpers/pcl-builder.js';

export const description = 'simple color RGB palette, foreground red, red rectangle';
export const bytes = job(
  cmd('*r', 3, 'U'), // simple color: RGB palette (8 entries)
  cmd('*v', 1, 'S'), // foreground = index 1 (red in the RGB simple palette)
  cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 300, 'a', 300, 'b', 0, 'P'),
  '\f',
);
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [{ page: 1, x: 142 + 100, y: 300 + 100, rgb: [255, 0, 0] }],
};
