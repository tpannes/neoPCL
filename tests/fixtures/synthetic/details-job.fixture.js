/** Job and page details (FR-060): PJL settings, copies, fonts, macros, page facts. */
import { bytes as cat, UEL, pjl, esc, cmd, softFont, block, macro } from '../../helpers/pcl-builder.js';

export const description = 'PJL copies/resolution/duplex, a downloaded font and a macro, two pages on one sheet';
export const bytes = cat(
  UEL, pjl('JOB NAME="details"'), pjl('SET COPIES=2'), pjl('SET RESOLUTION=600'), pjl('SET DUPLEX=ON'),
  pjl('ENTER LANGUAGE=PCL'), esc('E'),
  softFont(5, { format: 0, spacing: 0, pitch: 120 }, { 65: block(10, 20), 66: block(8, 20) }),
  macro(7, cmd('*c', 30, 'a', 30, 'b', 0, 'P')),
  cmd('&l', 26, 'a', 1, 'S'), cmd('(', 5, 'X'), cmd('*p', 300, 'x', 300, 'Y'), 'AB', '\f',
  cmd('&l', 1, 'o', 4, 'H'), cmd('&u', 600, 'D'), cmd('*t', 150, 'R'), cmd('&f', 7, 'y', 3, 'X'), cmd('*p', 600, 'x', 600, 'Y'), 'A', '\f',
  esc('E'), UEL, pjl('EOJ'), UEL,
);
export const expect = {
  pages: 2,
  errors: 0,
  summary: {
    pageCount: 2,
    sheetCount: 1,
    copies: 2,
    settings: { copies: 2, resolution: 600, duplex: 'long', jobName: 'details', language: 'PCL' },
    fontCount: 1,
    macroCount: 1,
    fonts: [{ id: 5, format: 0, formatName: 'PCL bitmap', bitmap: true, height: 12, pitch: 10, spacing: 'fixed', symbolSet: '10U', characters: 2, resolution: 300, pages: [1, 2] }],
    macros: [{ id: 7, pages: [2] }],
    counts: { error: 0 },
  },
  pageDetails: [
    {
      number: 1, size: { name: 'A4', widthMm: 210, heightMm: 297 }, orientation: 'portrait', duplex: 'duplex long edge',
      sheet: 1, side: 'front', fonts: [{ id: 5, characters: 2 }], macros: [],
    },
    {
      number: 2, orientation: 'landscape', sheet: 1, side: 'back', paperSource: 4, paperSourceName: 'Alternate tray',
      resolution: { pjl: 600, unitsPerInch: 600, raster: 150 }, fonts: [{ id: 5 }], macros: [7],
    },
  ],
};
