/**
 * PCL XL clipping (XL20 §6.3): SetClipRectangle, SetClipToPage, SetClipReplace and
 * SetClipIntersect with interior and exterior regions, SetClipMode (even-odd), SetPathToClip; a
 * clip that excludes everything draws nothing and is not an error.
 */
import { xlSession } from '../../helpers/pxl-builder.js';

export const description = 'clip rectangle, path clips inside and outside, clip rule, empty clip';
export const bytes = xlSession((w) => {
  w.beginPage({ size: 'eLetterPaper' }).source('pen', null).source('brush', 0);
  w.attr('ClipRegion', 'ubyte', 'eInterior').attr('BoundingBox', 'sint16_box', [1000, 1000, 2000, 2000]).op('SetClipRectangle');
  w.rect([500, 500, 2500, 2500]);
  w.op('SetClipToPage').rect([3000, 500, 3200, 700]);
  // outside an ellipse
  w.op('NewPath').attr('BoundingBox', 'sint16_box', [500, 3000, 1500, 4000]).op('EllipsePath');
  w.attr('ClipRegion', 'ubyte', 'eExterior').op('SetClipReplace').rect([500, 3000, 1500, 4000]);
  // intersection of two rectangles
  w.op('SetClipToPage').op('NewPath').attr('BoundingBox', 'sint16_box', [2000, 3000, 3000, 4000]).op('RectanglePath');
  w.attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipReplace');
  w.op('NewPath').attr('BoundingBox', 'sint16_box', [2500, 3000, 3500, 4000]).op('RectanglePath');
  w.attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipIntersect').rect([2000, 3000, 3500, 4000]);
  // even-odd clip rule: a ring
  w.op('SetClipToPage').attr('ClipMode', 'ubyte', 'eEvenOdd').op('SetClipMode');
  w.op('NewPath').attr('BoundingBox', 'sint16_box', [4000, 3000, 5000, 4000]).op('RectanglePath');
  w.attr('BoundingBox', 'sint16_box', [4250, 3250, 4750, 3750]).op('RectanglePath');
  w.attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipReplace').rect([4000, 3000, 5000, 4000]);
  // the clip as the path
  w.op('SetClipToPage').attr('ClipRegion', 'ubyte', 'eInterior').attr('BoundingBox', 'sint16_box', [100, 5000, 300, 5200]).op('SetClipRectangle');
  w.op('SetPathToClip').op('PaintPath');
  // an empty clip
  w.op('SetClipToPage').attr('ClipRegion', 'ubyte', 'eInterior').attr('BoundingBox', 'sint16_box', [100, 6000, 100, 6000]).op('SetClipRectangle');
  w.rect([0, 5900, 1000, 6100]);
  w.endPage();
});
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 1500, y: 1500, rgb: [0, 0, 0] },
    { page: 1, x: 700, y: 700, rgb: [255, 255, 255] },
    { page: 1, x: 3100, y: 600, rgb: [0, 0, 0] },
    { page: 1, x: 1000, y: 3500, rgb: [255, 255, 255] },
    { page: 1, x: 520, y: 3020, rgb: [0, 0, 0] },
    { page: 1, x: 2750, y: 3500, rgb: [0, 0, 0] },
    { page: 1, x: 2250, y: 3500, rgb: [255, 255, 255] },
    { page: 1, x: 3250, y: 3500, rgb: [255, 255, 255] },
    { page: 1, x: 4500, y: 3500, rgb: [255, 255, 255] },
    { page: 1, x: 4100, y: 3100, rgb: [0, 0, 0] },
    { page: 1, x: 200, y: 5100, rgb: [0, 0, 0] },
    { page: 1, x: 500, y: 6000, rgb: [255, 255, 255] },
  ],
};
