/** Escapement Encapsulated Text, `Esc&p#W` (IG 5-14). */
import { job, cmd, softFont, block, withData } from '../../helpers/pcl-builder.js';

/** Format 0, then character + signed 16-bit escapement in PCL units (1/300 inch here). */
const eet = new Uint8Array([0, 66, 0, 100, 66, 0, 100, 13, 0, 50]);

export const description = 'every character moves the cursor by its own escapement; a CR inside is printed, not executed';
export const bytes = job(
  softFont(5, { format: 0 }, { 66: { ...block(10, 20), deltaX: 48 } }),
  cmd('(', 5, 'X'), cmd('*p', 300, 'x', 300, 'Y'), withData('&p', 'W', eet), 'B', '\f',
);
export const expect = {
  pages: 1,
  errors: 0,
  // baseline at 900 dots, first glyph at 742 dots (see softfont-bitmap); 100 PCL units = 200 dots
  pixels: [
    { page: 1, x: 742 + 5, y: 900 - 10, rgb: [0, 0, 0] },
    { page: 1, x: 742 + 24 + 5, y: 900 - 10, rgb: [255, 255, 255] }, // the font's own advance is not used
    { page: 1, x: 742 + 200 + 5, y: 900 - 10, rgb: [0, 0, 0] },
    // after the CR (no glyph, escapement 50 units) the plain 'B' follows at 250 units
    { page: 1, x: 742 + 500 + 5, y: 900 - 10, rgb: [0, 0, 0] },
  ],
};
