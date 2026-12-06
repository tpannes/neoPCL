/**
 * PCL XL page setup (XL20 §5.2, §5.3; XL21 §3): session units, named and custom media sizes,
 * orientations, duplex binding, media source; the page coordinate system's origin is the upper
 * left corner of the page in its orientation (XL20 §1).
 */
import { xlSession } from '../../helpers/pxl-builder.js';

export const description = 'A4 portrait, Letter landscape, custom 5 × 7 inch reverse portrait, Legal duplex long edge';
export const bytes = xlSession((w) => {
  w.attr('CommentData', 'ubyte_array', 'page setup').op('Comment');
  // page 1: A4 portrait, tray 4 (eUpperCassette); 1 inch square at the origin
  w.beginPage({ size: 'eA4Paper', source: 'eUpperCassette' }).source('pen', null).source('brush', 0).rect([0, 0, 600, 600]).endPage();
  // page 2: Letter landscape: user (0, 0) is the physical lower left corner of the portrait sheet
  w.beginPage({ size: 'eLetterPaper', orientation: 'eLandscapeOrientation' }).source('pen', null).source('brush', 0).rect([0, 0, 600, 300]).endPage();
  // page 3: custom size 5 × 7 inch, reverse portrait: user (0, 0) is the lower right corner
  w.beginPage({ size: [5, 7], orientation: 'eReversePortrait' }).source('pen', null).source('brush', 0).rect([0, 0, 300, 300]).endPage();
  // pages 4 and 5: Legal, duplex long edge (eDuplexVerticalBinding), front and back
  w.beginPage({ size: 'eLegalPaper', duplex: 'eDuplexVerticalBinding', side: 'eFrontMediaSide' }).endPage(2);
  w.beginPage({ size: 'eLegalPaper', duplex: 'eDuplexVerticalBinding', side: 'eBackMediaSide' }).endPage(2);
});
export const expect = {
  state: 'ready',
  language: 'pclxl',
  pages: 5,
  sheets: 4,
  errors: 0,
  pageDetails: [
    { number: 1, size: { name: 'A4', widthMm: 210, heightMm: 297 }, orientation: 'portrait', duplex: 'simplex', paperSourceName: 'eUpperCassette', xl: { protocol: '3.0', units: '600 × 600 / inch' } },
    { number: 2, size: { name: 'Letter' }, orientation: 'landscape' },
    { number: 3, size: { name: 'Custom', widthMm: 127, heightMm: 178 }, orientation: 'reverse portrait' },
    { number: 4, size: { name: 'Legal' }, duplex: 'duplex long edge', copies: 2 },
  ],
  pixels: [
    { page: 1, x: 300, y: 300, rgb: [0, 0, 0] },
    { page: 1, x: 700, y: 300, rgb: [255, 255, 255] },
    // landscape: user x runs up the physical page, user y to the right
    { page: 2, x: 150, y: 6600 - 300, rgb: [0, 0, 0] },
    { page: 2, x: 450, y: 6600 - 300, rgb: [255, 255, 255] },
    // reverse portrait: the square is in the lower right corner
    { page: 3, x: 3000 - 150, y: 4200 - 150, rgb: [0, 0, 0] },
    { page: 3, x: 150, y: 150, rgb: [255, 255, 255] },
  ],
};
