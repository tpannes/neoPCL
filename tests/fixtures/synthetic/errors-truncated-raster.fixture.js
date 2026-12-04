/** A raster row cut off by the end of the job is reported; the rows before it are drawn. */
import { bytes as cat, UEL, pjl, esc, cmd, rasterRows } from '../../helpers/pcl-builder.js';

export const description = 'two full raster rows, then a row announcing 20 bytes of which 5 arrive';
export const bytes = cat(UEL, pjl('ENTER LANGUAGE=PCL'), esc('E'), cmd('*t', 300, 'R'), cmd('*r', 16, 'S'), cmd('*r', 0, 'A'),
  rasterRows([Uint8Array.of(0xff, 0xff), Uint8Array.of(0xff, 0xff)]), '\x1b*b20W', Uint8Array.of(1, 2, 3, 4, 5));
export const expect = { pages: 1, diagnostics: ['truncated'] };
