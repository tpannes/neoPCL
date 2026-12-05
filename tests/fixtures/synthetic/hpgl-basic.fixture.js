/**
 * HP-GL/2 in a PCL job (TRM chapters 17–23): lines, a filled rectangle and a label in the default
 * picture frame, whose origin is the lower left corner (left edge of the logical page, 0.5 inch
 * above the bottom edge).
 */
import { job, cmd } from '../../helpers/pcl-builder.js';

// A4 portrait at 600 dpi: logical page starts 142 dots from the left paper edge; the frame's
// lower left corner is at y = 7014 − 300 = 6714 dots; 1016 plotter units = 1 inch = 600 dots.
export const description = 'a 1-inch square outline, a filled rectangle and a label; the block is one command';
export const bytes = job(
  cmd('%', 0, 'B'),
  'IN;SP1;PW0.5;PU0,0;PD1016,0,1016,1016,0,1016,0,0;',
  'PU2032,0;RA3048,1016;',
  'PU0,2032;LBHELLO\x03',
  cmd('%', 0, 'A'),
  '\f',
);
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 142 + 3, y: 6400, rgb: [0, 0, 0] }, // left edge of the square
    { page: 1, x: 142 + 300, y: 6714 - 600, rgb: [0, 0, 0] }, // top edge of the square
    { page: 1, x: 142 + 300, y: 6714 - 300, rgb: [255, 255, 255] }, // inside the square
    { page: 1, x: 142 + 1500, y: 6714 - 300, rgb: [0, 0, 0] }, // filled rectangle
    { page: 1, x: 142 + 2000, y: 6714 - 300, rgb: [255, 255, 255] }, // right of it
  ],
  // the label: 11.5 point characters on the line 2 inches above the frame's lower edge
  ink: [{ page: 1, x: 142, y: 6714 - 1200 - 120, width: 500, height: 120, min: 500 }],
};
