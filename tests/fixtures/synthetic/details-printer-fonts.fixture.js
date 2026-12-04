/** Page details list the printer fonts a page asks for without downloading them (FR-060). */
import { job, cmd } from '../../helpers/pcl-builder.js';

export const description = 'page 1 uses CG Times, page 2 Courier; both are printer fonts';
export const bytes = job(
  cmd('(s', 1, 'p', 12, 'v', 0, 's', 0, 'b', 4101, 'T'), cmd('*p', 0, 'x', 0, 'Y'), 'Times\f',
  cmd('(s', 0, 'p', 10, 'h', 0, 's', 3, 'b', 4099, 'T'), 'Courier bold\f',
);
export const expect = {
  pages: 2,
  summary: { fontCount: 0, printerFontCount: 2 },
  pageDetails: [
    { number: 1, fonts: [], printerFonts: [{ typeface: 4101, typefaceName: 'CG Times', bold: false, spacing: 'proportional', sizes: ['12 pt'] }] },
    { number: 2, printerFonts: [{ typeface: 4099, typefaceName: 'Courier', bold: true, spacing: 'fixed' }] },
  ],
};
