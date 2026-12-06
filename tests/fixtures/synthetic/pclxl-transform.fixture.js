/**
 * PCL XL page coordinate system (XL20 §6.2, §6.12): SetPageOrigin, SetPageRotation (90 and 30
 * degrees, gs_rotate convention, research X5), SetPageScale by factors and by units,
 * SetPageDefaultCTM, and PushGS/PopGS restoring the matrix and the paint sources.
 */
import { xlSession } from '../../helpers/pxl-builder.js';

export const description = 'origin, rotation, scale, default matrix and the graphics state stack';
export const bytes = xlSession((w) => {
  w.beginPage({ size: 'eLetterPaper' }).source('pen', null).source('brush', 0);
  w.attr('PageOrigin', 'sint16_xy', [1000, 1000]).op('SetPageOrigin');
  w.rect([0, 0, 100, 100]);
  // rotated by 90°: user x runs down the page, user y to the left
  w.op('PushGS').attr('PageOrigin', 'sint16_xy', [1000, 0]).op('SetPageOrigin');
  w.attr('PageAngle', 'sint16', 90).op('SetPageRotation').rect([0, 0, 200, 100]);
  w.source('brush', null).op('PopGS');
  // scaled by 2
  w.op('PushGS').attr('PageOrigin', 'sint16_xy', [2000, 0]).op('SetPageOrigin');
  w.attr('PageScale', 'real32_xy', [2, 2]).op('SetPageScale').rect([0, 0, 100, 100]).op('PopGS');
  // rotated by 30°
  w.op('PushGS').attr('PageOrigin', 'sint16_xy', [0, 1000]).op('SetPageOrigin');
  w.attr('PageAngle', 'real32', 30).op('SetPageRotation').rect([0, 0, 400, 100]).op('PopGS');
  // back to the default matrix; the brush is black again after PopGS
  w.op('SetPageDefaultCTM').rect([100, 3000, 200, 3100]);
  // scale by units: 10 units per millimetre on a 600 per inch session
  w.op('PushGS').attr('PageOrigin', 'sint16_xy', [4000, 1000]).op('SetPageOrigin');
  w.attr('Measure', 'ubyte', 'eMillimeter').attr('UnitsPerMeasure', 'uint16_xy', [10, 10]).op('SetPageScale');
  w.rect([0, 0, 100, 100]).op('PopGS');
  w.endPage();
});
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 1050, y: 1050, rgb: [0, 0, 0] },
    { page: 1, x: 1950, y: 1100, rgb: [0, 0, 0] },
    { page: 1, x: 2050, y: 1100, rgb: [255, 255, 255] },
    { page: 1, x: 3150, y: 1150, rgb: [0, 0, 0] },
    { page: 1, x: 3250, y: 1150, rgb: [255, 255, 255] },
    { page: 1, x: 150, y: 3050, rgb: [0, 0, 0] },
    // 10 mm = 236 dots
    { page: 1, x: 4200, y: 1200, rgb: [0, 0, 0] },
    { page: 1, x: 4250, y: 1050, rgb: [255, 255, 255] },
  ],
  ink: [{ page: 1, x: 950, y: 1950, width: 450, height: 350, min: 30000 }],
};
