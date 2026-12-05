/**
 * HP-GL/2 picture frame (TRM 18-8 … 18-13), Enter HP-GL/2 mode with the pen at the PCL cursor,
 * encoded polylines (PE, TRM 20-34) and scaling (SC, TRM 19-40).
 */
import { job, cmd } from '../../helpers/pcl-builder.js';

// A 2 × 2 inch frame anchored 1 inch right of the logical page's left edge and 1 inch below the
// top margin (device x = 142 + 600, y = 900); its lower left corner is at y = 900 + 1200 = 2100.
// PE data: the relative pair (1016, 0) in base 64: 1016 → 2032 = 48 + 31·64 → bytes 63+48,
// 191+31; 0 → 191.
const pe = String.fromCharCode(63 + 48, 191 + 31, 191);
export const description = 'scaled 0–100 quarter fill in a moved picture frame; PE draws from the PCL cursor';
export const bytes = job(
  cmd('*p', 300, 'x', 300, 'Y'), cmd('*c', 0, 'T'), cmd('*c', 1440, 'x', 1440, 'Y'),
  cmd('%', 0, 'B'), 'IN;SP1;SC0,100,0,100;PU0,0;RA50,50;', cmd('%', 0, 'A'),
  // pen at the PCL cursor: 2.5 inch right of the logical page's left edge, 2.5 inch from its top
  cmd('*p', 750, 'x', 600, 'Y'), cmd('%', 1, 'B'), `SC;PW1;PE${pe};`, cmd('%', 0, 'A'),
  '\f',
);
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 742 + 300, y: 2100 - 300, rgb: [0, 0, 0] }, // lower left quarter of the frame
    { page: 1, x: 742 + 900, y: 2100 - 300, rgb: [255, 255, 255] }, // lower right quarter
    { page: 1, x: 742 + 300, y: 2100 - 900, rgb: [255, 255, 255] }, // upper left quarter
    { page: 1, x: 142 + 1500 + 150, y: 1500, rgb: [0, 0, 0] }, // the PE line
    { page: 1, x: 142 + 1500 - 50, y: 1500, rgb: [255, 255, 255] }, // left of its start
    { page: 1, x: 742 + 1200 + 100, y: 1500, rgb: [255, 255, 255] }, // clipped at the frame
  ],
};
