/**
 * PCL 5 passthrough on a PCL XL page (XL30 §2.2) and a PCL 5 font selected from PCL XL (§2.3):
 * a PCL 5 rectangle placed at the PCL XL cursor, PCL 5 state (the cursor) kept from one snippet
 * to the next, a form feed and a page size command that must not end or change the XL page,
 * and XL text in a PCL font chosen with PCLSelectFont. Units are 600 per inch, so one user unit
 * is one device dot and one PCL unit (the PCL unit is UnitsPerMeasure).
 */
import { xlSession } from '../../helpers/pxl-builder.js';

const ESC = '\x1b';

export const description = 'PCL 5 passthrough snippets and a PCL font selected from PCL XL';
export const bytes = xlSession((w) => {
  w.beginPage({ size: 'eLetterPaper' });
  w.source('pen', null).source('brush', 0);
  w.rect([100, 100, 300, 300]); // XL marks first: the passthrough is a snippet
  // snippet 1: a 400 × 200 rectangle at the XL cursor (1000, 1000), then the cursor moves right
  w.attr('Point', 'sint16_xy', [1000, 1000]).op('SetCursor');
  w.op('PassThrough').data(`${ESC}*c400a200b0P${ESC}*p+600X`);
  // snippet 2 (after an XL operator): the XL cursor is taken again, so the rectangle is at
  // (1000, 1500); the page size command and the form feed are ignored
  w.attr('Point', 'sint16_xy', [1000, 1500]).op('SetCursor');
  w.op('PassThrough').data(`${ESC}&l1A${ESC}*c400a200b0P\f`);
  // snippet 3: PCL text after the form feed (cursor at the top of the text area)
  w.op('PassThrough').data(`${ESC}(8U${ESC}(s0p10h12v0s0b3T${ESC}*p1000x2000YHHHH`);
  // PCL XL text in a PCL 5 font (Courier 24 point, selected by PCL commands)
  w.attr('PCLSelectFont', 'ubyte_array', `${ESC}(8U${ESC}(s0p5h24v0s3b3T`).op('SetFont');
  w.attr('Point', 'sint16_xy', [1000, 2600]).op('SetCursor');
  w.attr('TextData', 'ubyte_array', 'HH').op('Text');
  w.endPage();
});
export const expect = {
  pages: 1,
  sheets: 1,
  errors: 0,
  pageSizes: [2],
  pixels: [
    { page: 1, x: 200, y: 200, rgb: [0, 0, 0] },
    { page: 1, x: 1200, y: 1100, rgb: [0, 0, 0] },
    { page: 1, x: 900, y: 1100, rgb: [255, 255, 255] },
    { page: 1, x: 1200, y: 1600, rgb: [0, 0, 0] },
  ],
  ink: [
    // PCL y positions count from the top margin (1/6 inch here); x from the logical page
    { page: 1, x: 1150, y: 2000, width: 250, height: 100, min: 1500 }, // HHHH, 12 point
    { page: 1, x: 1000, y: 2470, width: 250, height: 130, min: 3000 }, // HH, 24 point bold
  ],
};
