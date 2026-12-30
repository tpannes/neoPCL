/**
 * PCL XL text (XL20 §6.5, §7.4; App. P): printer-resident fonts selected by name and drawn with
 * the bundled substitutes, XSpacingData, CharAngle, CharScale, CharShear, CharBoldValue, the
 * vertical substitution mode, WritingMode, TextPath and an unknown font name chosen by its style.
 * Units are 600 per inch, so one user unit is one device dot.
 */
import { xlSession } from '../../helpers/pxl-builder.js';

const ARIAL_BD = 'Arial         Bd';
const COURIER = 'Courier         ';
const UNKNOWN = 'FancyScript Roman';

/**
 * Selects a font.
 * @param {import('../../helpers/pxl-builder.js').XlWriter} w Writer.
 * @param {string} name Font name.
 * @param {number} size Char size in user units.
 * @returns {void}
 */
function font(w, name, size) {
  w.attr('FontName', 'ubyte_array', name).attr('CharSize', 'uint16', size).attr('SymbolSet', 'uint16', 629).op('SetFont');
}

/**
 * Draws text at a point.
 * @param {import('../../helpers/pxl-builder.js').XlWriter} w Writer.
 * @param {number[]} at Point.
 * @param {string} text Text.
 * @param {number[]} [xs] X spacing.
 * @returns {void}
 */
function text(w, at, text, xs) {
  w.attr('Point', 'sint16_xy', at).op('SetCursor');
  w.attr('TextData', 'ubyte_array', text);
  if (xs) w.attr('XSpacingData', 'sint16_array', xs);
  w.op('Text');
}

export const description = 'resident fonts by name, spacing, char angle/scale/shear/bold, TextPath';
export const bytes = xlSession((w) => {
  w.beginPage({ size: 'eLetterPaper' });
  w.source('brush', 0).source('pen', null);
  font(w, ARIAL_BD, 300);
  // the cursor moves only by XSpacingData (XL20 p. 197): the advance of H in Liberation Sans Bold
  text(w, [200, 600], 'HH', [217, 217]);
  // Courier with explicit spacing: three I 300 units apart
  font(w, COURIER, 300);
  text(w, [200, 1000], 'III', [300, 300, 0]);
  // rotated, scaled and sheared text, bold value and vertical substitution (recorded only)
  font(w, ARIAL_BD, 300);
  w.attr('CharAngle', 'sint16', 90).op('SetCharAngle');
  text(w, [1800, 600], 'H');
  w.attr('CharAngle', 'sint16', 0).op('SetCharAngle');
  w.attr('CharScale', 'real32_xy', [2, 1]).op('SetCharScale');
  text(w, [200, 1400], 'H');
  w.attr('CharScale', 'real32_xy', [1, 1]).op('SetCharScale');
  w.attr('CharShear', 'real32_xy', [0.5, 0]).op('SetCharShear');
  text(w, [1000, 1400], 'H');
  w.attr('CharShear', 'real32_xy', [0, 0]).op('SetCharShear');
  w.attr('CharBoldValue', 'real32', 0.1).op('SetCharBoldValue');
  w.attr('CharSubModeArray', 'ubyte_array', [1]).op('SetCharSubMode');
  w.attr('WritingMode', 'ubyte', 0).op('SetCharAttributes');
  // TextPath adds the outlines to the path; PaintPath fills them
  w.op('NewPath').attr('Point', 'sint16_xy', [200, 1900]).op('SetCursor');
  w.attr('TextData', 'ubyte_array', 'H').op('TextPath').op('PaintPath');
  // an unknown name: a serif substitute is chosen by the word "Roman"
  font(w, UNKNOWN, 300);
  text(w, [1000, 1900], 'H');
  w.endPage();
});
export const expect = {
  pages: 1,
  errors: 0,
  diagnostics: ['fontSubstituted'],
  requested: [
    { typeface: ARIAL_BD.trim(), substitute: 'Liberation Sans Bold', pages: [1] },
    { typeface: COURIER.trim(), substitute: 'Liberation Mono', pages: [1] },
    { typeface: UNKNOWN, substitute: 'Liberation Serif', pages: [1] },
  ],
  // cap height of a 300 unit Liberation font is about 207 dots
  ink: [
    { page: 1, x: 200, y: 390, width: 430, height: 210, min: 30000 }, // HH
    { page: 1, x: 200, y: 800, width: 800, height: 200, min: 20000 }, // III, 300 apart
    { page: 1, x: 1590, y: 390, width: 210, height: 210, min: 15000 }, // rotated counterclockwise
    { page: 1, x: 200, y: 1190, width: 400, height: 210, min: 35000 }, // twice as wide
    { page: 1, x: 200, y: 1690, width: 200, height: 210, min: 15000 }, // TextPath
    { page: 1, x: 1000, y: 1700, width: 210, height: 200, min: 10000 }, // serif substitute
  ],
  pixels: [
    { page: 1, x: 1900, y: 700, rgb: [255, 255, 255] },
    // the sheared H leans to the right: its left stem has moved at the top, not at the baseline
    { page: 1, x: 1045, y: 1395, rgb: [0, 0, 0] },
    { page: 1, x: 1045, y: 1200, rgb: [255, 255, 255] },
    { page: 1, x: 1140, y: 1200, rgb: [0, 0, 0] },
    { page: 1, x: 420, y: 1220, rgb: [255, 255, 255] }, // between the scaled stems
  ],
};
