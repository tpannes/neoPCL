/** Printer-resident fonts are drawn with substitutes and reported (FR-040, FR-041). */
import { job, cmd } from '../../helpers/pcl-builder.js';

export const description = 'CG Times, Univers, Courier and Line Printer selected by characteristics';
export const bytes = job(
  cmd('(s', 1, 'p', 12, 'v', 0, 's', 0, 'b', 4101, 'T'), cmd('*p', 0, 'x', 0, 'Y'), 'CG Times\r\n',
  cmd('(s', 1, 'p', 12, 'v', 0, 's', 3, 'b', 4148, 'T'), 'Univers Bold\r\n',
  cmd('(s', 0, 'p', 10, 'h', 0, 's', 0, 'b', 4099, 'T'), 'Courier\f',
  cmd('(s', 0, 'p', 16.67, 'h', 0, 'T'), 'Line Printer\f',
);
export const expect = {
  pages: 2,
  errors: 0,
  diagnostics: ['fontSubstituted'],
  requested: [
    { typeface: 4101, substitute: 'Liberation Serif', pages: [1] },
    { typeface: 4148, substitute: 'Liberation Sans Bold', pages: [1] },
    { typeface: 4099, substitute: 'Liberation Mono', pages: [1] },
    { typeface: 0, substitute: 'Liberation Mono', pages: [2] },
  ],
  ink: [{ page: 1, x: 142, y: 300, width: 600, height: 400, min: 2000 }, { page: 2, x: 142, y: 300, width: 600, height: 400, min: 1000 }],
};
