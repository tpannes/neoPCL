/**
 * PCL XL images and raster patterns (XL20 §7.5–§7.7; XL21 §3, App. Q): 8-bit gray, RLE and delta
 * row compression, 1- and 4-bit indexed and 8-bit RGB pixels, destination size scaling, images
 * rotated by 90° and 30°, raster patterns with session and page persistence as brush, and scan
 * lines. JPEG blocks need the browser's decoder and are covered by the local job tests.
 */
import { xlSession } from '../../helpers/pxl-builder.js';

/**
 * Moves the cursor.
 * @param {import('../../helpers/pxl-builder.js').XlWriter} w Writer.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {import('../../helpers/pxl-builder.js').XlWriter} Writer.
 */
const at = (w, x, y) => w.attr('Point', 'sint16_xy', [x, y]).op('SetCursor');

/**
 * Defines an 8 × 8 one-bit gray raster pattern.
 * @param {import('../../helpers/pxl-builder.js').XlWriter} w Writer.
 * @param {number} id Pattern ID.
 * @param {string} persistence PatternPersistence.
 * @param {number[]} rows Eight row bytes.
 * @returns {void}
 */
function pattern(w, id, persistence, rows) {
  w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e1Bit')
    .attr('SourceWidth', 'uint16', 8).attr('SourceHeight', 'uint16', 8).attr('DestinationSize', 'uint16_xy', [8, 8])
    .attr('PatternDefineID', 'sint16', id).attr('PatternPersistence', 'ubyte', persistence).op('BeginRastPattern');
  w.attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 8).attr('CompressMode', 'ubyte', 'eNoCompression')
    .op('ReadRastPattern').data(rows.flatMap((r) => [r, 0, 0, 0]));
  w.op('EndRastPattern');
}

export const description = 'image formats and compressions, rotated images, raster patterns, scan lines';
export const bytes = xlSession((w) => {
  w.beginPage({ size: 'eLetterPaper' }).colorSpace('eGray').source('pen', null).source('brush', 0);
  // 8-bit gray, uncompressed: a 4 × 2 checkerboard of 100-dot squares
  at(w, 100, 100).image({ width: 4, height: 2, dest: [400, 200], rows: [0, 255, 0, 255, 255, 0, 255, 0] });
  // RLE (PackBits over the block): black row, white row
  at(w, 600, 100).image({ width: 4, height: 2, dest: [400, 200], compress: 'eRLECompression', rows: [0xfd, 0, 0xfd, 255] });
  // delta row: row 1 sets all four bytes, row 2 repeats it (byte count 0)
  at(w, 1100, 100).image({ width: 4, height: 2, dest: [400, 200], compress: 'eDeltaRowCompression', rows: [5, 0, 0x60, 0, 0, 255, 255, 0, 0] });
  // 1-bit indexed with an RGB palette: red then blue
  w.colorSpace('eRGB', { palette: [255, 0, 0, 0, 0, 255] }).source('pen', null);
  at(w, 100, 500).image({ width: 8, height: 1, dest: [400, 100], mapping: 'eIndexedPixel', depth: 'e1Bit', rows: [0x0f, 0, 0, 0] });
  // 4-bit indexed: black, then green
  w.colorSpace('eRGB', { palette: [0, 0, 0, 255, 255, 255, 0, 255, 0] }).source('pen', null);
  at(w, 600, 500).image({ width: 2, height: 1, dest: [200, 100], mapping: 'eIndexedPixel', depth: 'e4Bit', rows: [0x02, 0, 0, 0] });
  // 8-bit RGB direct: red, green
  w.colorSpace('eRGB').source('pen', null);
  at(w, 1100, 500).image({ width: 2, height: 1, dest: [200, 100], rows: [255, 0, 0, 0, 255, 0, 0, 0] });
  // rotated by 90°: the image runs down the page
  w.colorSpace('eGray').source('pen', null).op('PushGS');
  w.attr('PageOrigin', 'sint16_xy', [2000, 100]).op('SetPageOrigin').attr('PageAngle', 'sint16', 90).op('SetPageRotation');
  at(w, 0, 0).image({ width: 2, height: 1, dest: [200, 100], rows: [0, 255, 0, 0] }).op('PopGS');
  // rotated by 30°
  w.op('PushGS').attr('PageOrigin', 'sint16_xy', [2500, 100]).op('SetPageOrigin').attr('PageAngle', 'sint16', 30).op('SetPageRotation');
  at(w, 0, 0).image({ width: 1, height: 1, dest: [300, 300], rows: [0, 0, 0, 0] }).op('PopGS');
  // raster patterns: half black (session), all black (page)
  pattern(w, 1, 'eSessionPattern', [0, 0, 0, 0, 255, 255, 255, 255]);
  pattern(w, 2, 'ePagePattern', [0, 0, 0, 0, 0, 0, 0, 0]);
  w.attr('PatternSelectID', 'sint16', 1).op('SetBrushSource').source('pen', null).rect([100, 1000, 900, 1800]);
  w.attr('PatternSelectID', 'sint16', 2).op('SetBrushSource').rect([1000, 1000, 1200, 1200]);
  // scan lines: one line from x 100 to 300 at y 2000
  w.source('brush', 0).op('BeginScan');
  w.attr('NumberOfScanLines', 'uint16', 1).op('ScanLineRel').data([3, 100, 0, 0xd0, 0x07, 1, 0, 0, 0, 200]);
  w.op('EndScan');
  w.endPage();
});
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 150, y: 150, rgb: [0, 0, 0] },
    { page: 1, x: 250, y: 150, rgb: [255, 255, 255] },
    { page: 1, x: 150, y: 250, rgb: [255, 255, 255] },
    { page: 1, x: 250, y: 250, rgb: [0, 0, 0] },
    { page: 1, x: 650, y: 150, rgb: [0, 0, 0] },
    { page: 1, x: 650, y: 250, rgb: [255, 255, 255] },
    { page: 1, x: 1150, y: 150, rgb: [0, 0, 0] },
    { page: 1, x: 1350, y: 150, rgb: [255, 255, 255] },
    { page: 1, x: 1150, y: 250, rgb: [0, 0, 0] },
    { page: 1, x: 120, y: 550, rgb: [255, 0, 0] },
    { page: 1, x: 480, y: 550, rgb: [0, 0, 255] },
    { page: 1, x: 650, y: 550, rgb: [0, 0, 0] },
    { page: 1, x: 750, y: 550, rgb: [0, 255, 0] },
    { page: 1, x: 1150, y: 550, rgb: [255, 0, 0] },
    { page: 1, x: 1250, y: 550, rgb: [0, 255, 0] },
    { page: 1, x: 1950, y: 150, rgb: [0, 0, 0] },
    { page: 1, x: 1950, y: 250, rgb: [255, 255, 255] },
    { page: 1, x: 1100, y: 1100, rgb: [0, 0, 0] },
    { page: 1, x: 200, y: 2000, rgb: [0, 0, 0] },
    { page: 1, x: 200, y: 2002, rgb: [255, 255, 255] },
  ],
  gray: [{ page: 1, x: 500, y: 1400, min: 100, max: 160 }],
  ink: [{ page: 1, x: 2200, y: 80, width: 500, height: 450, min: 50000 }],
};
