/** TrueType soft font, header format 15, characters as format 15 descriptors (IG 10-24, 11-15). */
import { job, cmd, trueTypeSoftFont, assetFont, compositeComponents } from '../../helpers/pcl-builder.js';

const ttf = assetFont('LiberationSans-Regular.ttf');
// glyph indexes in Liberation Sans 2.1.5: H = 43, Ä = 134 (composite of A and dieresis)
const parts = compositeComponents(ttf, 134);
const chars = { 72: 43, 0xd8: 134 };
parts.forEach((g, i) => { chars[0xf0 + i] = g; });

export const description = 'a 72 pt H and Ä (composite) from a downloaded TrueType font';
export const bytes = job(
  trueTypeSoftFont(3, ttf, { format: 15, chars }),
  cmd('(s', 72, 'V'), cmd('(', 3, 'X'), cmd('*p', 0, 'x', 600, 'Y'), 'H', '\xd8', '\f',
);
export const expect = {
  pages: 1,
  fonts: 1,
  errors: 0,
  // baseline at 300 + 1200 dots; the H stem (Liberation Sans: x 164…348 of 2048 em at 600 dots/em)
  pixels: [
    { page: 1, x: 142 + 75, y: 1500 - 100, rgb: [0, 0, 0] },
    { page: 1, x: 142 + 20, y: 1500 - 100, rgb: [255, 255, 255] },
  ],
  ink: [{ page: 1, x: 142 + 430, y: 1500 - 500, width: 400, height: 500, min: 5000 }],
};
