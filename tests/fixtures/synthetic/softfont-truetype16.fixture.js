/** TrueType soft font with header format 16 (32-bit segment sizes, IG 10-26). */
import { job, cmd, trueTypeSoftFont, assetFont } from '../../helpers/pcl-builder.js';

export const description = 'format 16 header with the same glyph as format 15';
export const bytes = job(
  trueTypeSoftFont(4, assetFont('LiberationSerif-Regular.ttf'), { format: 16, chars: { 73: 44 } }),
  cmd('(s', 72, 'V'), cmd('(', 4, 'X'), cmd('*p', 0, 'x', 600, 'Y'), 'I', '\f',
);
export const expect = { pages: 1, errors: 0, ink: [{ page: 1, x: 142, y: 1500 - 600, width: 400, height: 600, min: 3000 }] };
