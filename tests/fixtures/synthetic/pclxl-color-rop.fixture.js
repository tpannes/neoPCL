/**
 * PCL XL color and raster operations (XL20 §6.4, §6.6, §6.13, App. M): gray and RGB colors as
 * bytes and as reals, a direct color with a palette set (XL20 p. 89), null brush, ROP3 codes 90, 102, 204 and 240, transparency modes,
 * and the operators that are recorded without effect on the view (XL21, XL30).
 */
import { xlSession } from '../../helpers/pxl-builder.js';

export const description = 'colors, palette, null brush, ROP3 and ignored print-quality operators';
export const bytes = xlSession((w) => {
  w.beginPage({ size: 'eLetterPaper' }).source('pen', null);
  w.colorSpace('eGray').source('pen', null).source('brush', 128).rect([100, 100, 300, 300]);
  w.colorSpace('eRGB').source('pen', null).source('brush', [0, 0, 255]).rect([400, 100, 600, 300]);
  w.attr('RGBColor', 'real32_array', [1, 0, 0]).op('SetBrushSource').rect([700, 100, 900, 300]);
  w.colorSpace('eRGB', { palette: [255, 255, 0, 255, 0, 0] }).source('pen', null).source('brush', [0, 255, 0]).rect([1000, 100, 1200, 300]);
  // null brush, black pen
  w.colorSpace('eRGB').source('brush', null).source('pen', 0).attr('PenWidth', 'uint16', 10).op('SetPenWidth').rect([1300, 100, 1500, 300]);
  // ROP3
  w.source('pen', null).source('brush', 0).rect([100, 500, 500, 900]);
  w.attr('ROP3', 'ubyte', 90).op('SetROP').source('brush', [255, 255, 255]).rect([300, 500, 700, 900]);
  w.attr('ROP3', 'ubyte', 204).op('SetROP').source('brush', [255, 0, 0]).rect([100, 1000, 300, 1200]);
  w.attr('ROP3', 'ubyte', 240).op('SetROP').rect([400, 1000, 600, 1200]);
  w.attr('ROP3', 'ubyte', 252).op('SetROP').source('brush', 0).rect([700, 1000, 900, 1200]);
  w.attr('ROP3', 'ubyte', 102).op('SetROP').rect([800, 1000, 1000, 1200]);
  w.attr('ROP3', 'ubyte', 252).op('SetROP');
  w.attr('TxMode', 'ubyte', 'eTransparent').op('SetSourceTxMode').attr('TxMode', 'ubyte', 'eTransparent').op('SetPatternTxMode');
  // recorded, no effect
  w.attr('ColorTreatment', 'ubyte', 'eVivid').op('SetColorTreatment');
  w.attr('DeviceMatrix', 'ubyte', 0).op('SetHalftoneMethod');
  w.op('SetNeutralAxis').op('BeginUserDefinedLineCaps').op('EndUserDefinedLineCaps').op('SetColorTrapping').op('SetAdaptiveHalftoning');
  // SetDefaultGS: black brush and pen again
  w.source('brush', [0, 255, 0]).op('SetDefaultGS').source('pen', null).rect([1300, 1000, 1500, 1200]);
  w.endPage();
});
export const expect = {
  pages: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 200, y: 200, rgb: [128, 128, 128] },
    { page: 1, x: 500, y: 200, rgb: [0, 0, 255] },
    { page: 1, x: 800, y: 200, rgb: [255, 0, 0] },
    { page: 1, x: 1100, y: 200, rgb: [0, 255, 0] },
    { page: 1, x: 1400, y: 200, rgb: [255, 255, 255] },
    { page: 1, x: 1302, y: 200, rgb: [0, 0, 0] },
    // T xor D: white brush inverts the black rectangle and blackens white paper
    { page: 1, x: 200, y: 700, rgb: [0, 0, 0] },
    { page: 1, x: 400, y: 700, rgb: [255, 255, 255] },
    { page: 1, x: 600, y: 700, rgb: [0, 0, 0] },
    // S: the black path source, whatever the brush
    { page: 1, x: 200, y: 1100, rgb: [0, 0, 0] },
    // T: the brush color
    { page: 1, x: 500, y: 1100, rgb: [255, 0, 0] },
    // S xor D with a black source keeps the page
    { page: 1, x: 850, y: 1100, rgb: [0, 0, 0] },
    { page: 1, x: 950, y: 1100, rgb: [255, 255, 255] },
    { page: 1, x: 1400, y: 1100, rgb: [0, 0, 0] },
  ],
};
