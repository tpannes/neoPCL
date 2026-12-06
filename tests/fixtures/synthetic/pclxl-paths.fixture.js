/**
 * PCL XL paths and painting (XL20 §6.9, §6.11, §7.2, §7.3): lines with attribute and embedded
 * points, absolute and relative Béziers, arcs, chords, pies, ellipses, rectangles and rounded
 * rectangles; non-zero and even-odd fill; pen width, caps, joins, miter limit and dashes.
 * Units are 600 per inch, so one user unit is one device dot.
 */
import { xlSession } from '../../helpers/pxl-builder.js';

/**
 * Embedded sint16 points (low byte first, DataOrg of the builder).
 * @param {number[]} pts x0, y0, x1, y1, ….
 * @returns {number[]} Bytes.
 */
function points(pts) {
  const out = [];
  for (const v of pts) out.push(v & 0xff, (v >> 8) & 0xff);
  return out;
}

export const description = 'lines, curves, figures, fill rules and line attributes';
export const bytes = xlSession((w) => {
  w.beginPage({ size: 'eLetterPaper' });
  w.source('pen', null).source('brush', 0);
  // filled triangle
  w.op('NewPath').attr('Point', 'sint16_xy', [100, 100]).op('SetCursor');
  w.attr('EndPoint', 'sint16_xy', [500, 100]).op('LinePath');
  w.attr('EndPoint', 'sint16_xy', [100, 500]).op('LinePath').op('CloseSubPath').op('PaintPath');
  // even-odd: the inner rectangle is a hole
  w.attr('FillMode', 'ubyte', 'eEvenOdd').op('SetFillMode').op('NewPath');
  w.attr('BoundingBox', 'sint16_box', [600, 100, 1000, 500]).op('RectanglePath');
  w.attr('BoundingBox', 'sint16_box', [700, 200, 900, 400]).op('RectanglePath').op('PaintPath');
  // non-zero: both rectangles turn the same way, no hole
  w.attr('FillMode', 'ubyte', 'eNonZeroWinding').op('SetFillMode').op('NewPath');
  w.attr('BoundingBox', 'sint16_box', [1100, 100, 1500, 500]).op('RectanglePath');
  w.attr('BoundingBox', 'sint16_box', [1200, 200, 1400, 400]).op('RectanglePath').op('PaintPath');
  // thick stroke with embedded relative points
  w.source('brush', null).source('pen', 0);
  w.attr('PenWidth', 'uint16', 40).op('SetPenWidth');
  w.attr('LineCapStyle', 'ubyte', 'eRoundCap').op('SetLineCap');
  w.attr('LineJoinStyle', 'ubyte', 'eRoundJoin').op('SetLineJoin');
  w.attr('MiterLength', 'uint16', 5).op('SetMiterLimit');
  w.op('NewPath').attr('Point', 'sint16_xy', [100, 700]).op('SetCursor');
  w.attr('NumberOfPoints', 'uint16', 2).attr('PointType', 'ubyte', 'eSint16').op('LineRelPath').data(points([400, 0, 0, 200]));
  w.op('PaintPath');
  // dashed line, then solid again
  w.attr('PenWidth', 'uint16', 10).op('SetPenWidth').attr('LineCapStyle', 'ubyte', 'eButtCap').op('SetLineCap');
  w.attr('LineDashStyle', 'uint16_array', [100, 100]).attr('DashOffset', 'uint16', 0).op('SetLineDash');
  w.op('NewPath').attr('Point', 'sint16_xy', [100, 1000]).op('SetCursor');
  w.attr('EndPoint', 'sint16_xy', [900, 1000]).op('LinePath').op('PaintPath');
  w.attr('SolidLine', 'ubyte', 0).op('SetLineDash');
  // Béziers: attribute form and embedded relative form; cursor moved relatively
  w.op('NewPath').attr('Point', 'sint16_xy', [100, 1300]).op('SetCursor');
  w.attr('ControlPoint1', 'sint16_xy', [300, 1100]).attr('ControlPoint2', 'sint16_xy', [500, 1500]).attr('EndPoint', 'sint16_xy', [700, 1300]).op('BezierPath');
  w.attr('Point', 'sint16_xy', [200, 0]).op('SetCursorRel');
  w.attr('NumberOfPoints', 'uint16', 3).attr('PointType', 'ubyte', 'eSint16').op('BezierRelPath').data(points([100, -200, 300, 200, 400, 0]));
  w.op('PaintPath');
  // arcs and figures
  w.op('NewPath').attr('BoundingBox', 'sint16_box', [100, 1700, 500, 2100]).attr('StartPoint', 'sint16_xy', [500, 1900]).attr('EndPoint', 'sint16_xy', [100, 1900]).op('ArcPath').op('PaintPath');
  w.source('brush', 0).source('pen', null);
  w.attr('BoundingBox', 'sint16_box', [600, 1700, 1000, 2100]).op('Ellipse');
  w.op('NewPath').attr('BoundingBox', 'sint16_box', [1100, 1700, 1500, 2100]).op('EllipsePath').op('PaintPath');
  w.attr('BoundingBox', 'sint16_box', [100, 2200, 500, 2600]).attr('StartPoint', 'sint16_xy', [500, 2400]).attr('EndPoint', 'sint16_xy', [100, 2400]).op('Chord');
  w.op('NewPath').attr('BoundingBox', 'sint16_box', [600, 2200, 1000, 2600]).attr('StartPoint', 'sint16_xy', [1000, 2400]).attr('EndPoint', 'sint16_xy', [600, 2400]).op('ChordPath').op('PaintPath');
  w.attr('BoundingBox', 'sint16_box', [1100, 2200, 1500, 2600]).attr('StartPoint', 'sint16_xy', [1500, 2400]).attr('EndPoint', 'sint16_xy', [1100, 2400]).op('Pie');
  w.op('NewPath').attr('BoundingBox', 'sint16_box', [1600, 2200, 2000, 2600]).attr('StartPoint', 'sint16_xy', [2000, 2400]).attr('EndPoint', 'sint16_xy', [1600, 2400]).op('PiePath').op('PaintPath');
  w.attr('BoundingBox', 'sint16_box', [100, 2700, 500, 3100]).attr('EllipseDimension', 'uint16_xy', [200, 200]).op('RoundRectangle');
  w.op('NewPath').attr('BoundingBox', 'sint16_box', [600, 2700, 1000, 3100]).attr('EllipseDimension', 'uint16_xy', [100, 100]).op('RoundRectanglePath').op('PaintPath');
  w.attr('BoundingBox', 'sint16_box', [1100, 2700, 1500, 3100]).op('Rectangle');
  w.endPage();
});
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 150, y: 150, rgb: [0, 0, 0] },
    { page: 1, x: 450, y: 450, rgb: [255, 255, 255] },
    { page: 1, x: 650, y: 150, rgb: [0, 0, 0] },
    { page: 1, x: 800, y: 300, rgb: [255, 255, 255] },
    { page: 1, x: 1300, y: 300, rgb: [0, 0, 0] },
    { page: 1, x: 300, y: 700, rgb: [0, 0, 0] },
    { page: 1, x: 300, y: 730, rgb: [255, 255, 255] },
    { page: 1, x: 500, y: 800, rgb: [0, 0, 0] },
    { page: 1, x: 150, y: 1000, rgb: [0, 0, 0] },
    { page: 1, x: 250, y: 1000, rgb: [255, 255, 255] },
    { page: 1, x: 800, y: 1900, rgb: [0, 0, 0] },
    { page: 1, x: 610, y: 1710, rgb: [255, 255, 255] },
    { page: 1, x: 1300, y: 1900, rgb: [0, 0, 0] },
    { page: 1, x: 300, y: 2900, rgb: [0, 0, 0] },
    { page: 1, x: 105, y: 2705, rgb: [255, 255, 255] },
    { page: 1, x: 1105, y: 2705, rgb: [0, 0, 0] },
  ],
  ink: [
    { page: 1, x: 100, y: 1100, width: 1300, height: 400, min: 500 },
    { page: 1, x: 80, y: 1680, width: 440, height: 440, min: 300 },
    { page: 1, x: 100, y: 2200, width: 400, height: 400, min: 20000 },
    { page: 1, x: 600, y: 2200, width: 400, height: 400, min: 20000 },
    { page: 1, x: 1100, y: 2200, width: 400, height: 400, min: 20000 },
    { page: 1, x: 1600, y: 2200, width: 400, height: 400, min: 20000 },
    { page: 1, x: 600, y: 2700, width: 400, height: 400, min: 100000 },
  ],
};
