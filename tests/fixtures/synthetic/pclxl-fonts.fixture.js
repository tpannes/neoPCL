/**
 * PCL XL font downloads (XL20 §5.7–§5.9, App. L; FDL §3, §4): a 600 dpi bitmap font and a
 * TrueType font (GT segment from Liberation Sans) with characters of classes 0, 1 and 2, then
 * RemoveFont. Units are 600 per inch, so one user unit is one device dot.
 */
import { assetFont } from '../../helpers/pcl-builder.js';
import { xlSession, fontHeader, bitmapChar, brSegment, gtSegment, trueTypeChar } from '../../helpers/pxl-builder.js';

const ttf = assetFont('LiberationSans-Regular.ttf');
const BITMAP = 'Bitmap A        ';
const TT = 'TT Test         ';
const block = (w, h) => Array.from({ length: h }, () => Array(w).fill(1));

export const description = 'downloaded bitmap and TrueType fonts (classes 0, 1, 2) and RemoveFont';
export const bytes = xlSession((w) => {
  w.font(BITMAP, fontHeader({ scaling: 'bitmap', chars: 2, segments: [brSegment(600)] }));
  w.chars(BITMAP, [
    { code: 65, data: bitmapChar({ left: 0, top: 60, width: 40, height: 60, rows: block(40, 60) }) },
    { code: 66, data: bitmapChar({ left: 10, top: 20, width: 20, height: 20, rows: block(20, 20) }) },
  ]);
  // Liberation Sans 2.1.5 glyph indexes: H 43, E 40, L 47 (advances 1479, 1366, 1139 of 2048)
  w.font(TT, fontHeader({ scaling: 'truetype', chars: 3, segments: [gtSegment(ttf)] }));
  w.chars(TT, [
    { code: 72, data: trueTypeChar(ttf, 43) },
    { code: 69, data: trueTypeChar(ttf, 40, { cls: 1, lsb: 0, advance: 1366 }) },
    { code: 76, data: trueTypeChar(ttf, 47, { cls: 2, lsb: 0, advance: 1139, tsb: 0 }) },
  ]);
  w.beginPage({ size: 'eLetterPaper' });
  w.source('brush', 0).source('pen', null);
  // bitmap: A fills x 200…240, y 340…400; B (left 10) starts 40 dots later
  w.attr('FontName', 'ubyte_array', BITMAP).attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 590).op('SetFont');
  w.attr('Point', 'sint16_xy', [200, 400]).op('SetCursor');
  // the cursor moves only by XSpacingData (XL20 p. 197)
  w.attr('TextData', 'ubyte_array', 'AB').attr('XSpacingData', 'sint16_array', [40, 40]).op('Text');
  // TrueType: 600 units = one inch em; H at 200, E at 200 + 433, L at 633 + 400
  w.attr('FontName', 'ubyte_array', TT).attr('CharSize', 'uint16', 600).attr('SymbolSet', 'uint16', 590).op('SetFont');
  w.attr('Point', 'sint16_xy', [200, 1200]).op('SetCursor');
  w.attr('TextData', 'ubyte_array', 'HEL').attr('XSpacingData', 'sint16_array', [433, 400, 334]).op('Text');
  w.endPage();
  w.attr('FontName', 'ubyte_array', BITMAP).op('RemoveFont');
});
export const expect = {
  pages: 1,
  fonts: 2,
  errors: 0,
  pixels: [
    { page: 1, x: 220, y: 370, rgb: [0, 0, 0] },
    { page: 1, x: 245, y: 370, rgb: [255, 255, 255] },
    { page: 1, x: 260, y: 390, rgb: [0, 0, 0] },
    { page: 1, x: 200 + 75, y: 1100, rgb: [0, 0, 0] },
    { page: 1, x: 200 + 20, y: 1100, rgb: [255, 255, 255] },
    { page: 1, x: 633 + 75, y: 1100, rgb: [0, 0, 0] },
    { page: 1, x: 1033 + 75, y: 1100, rgb: [0, 0, 0] },
  ],
  ink: [{ page: 1, x: 200, y: 800, width: 1150, height: 400, min: 40000 }],
};
