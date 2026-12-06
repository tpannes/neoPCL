/**
 * A PCL XL stream is opened (feature 002) and its errors are reported: here a BeginSession without
 * UnitsPerMeasure (XL20 App. K MissingAttribute) and no page.
 */
import { bytes as cat, UEL, pjl } from '../../helpers/pcl-builder.js';

export const description = 'a PJL-wrapped PCL XL stream with an incomplete BeginSession';
export const bytes = cat(UEL, pjl('JOB'), pjl('ENTER LANGUAGE=PCLXL'), ') HP-PCL XL;3;0;Comment\r\n', Uint8Array.of(0xc0, 0x00, 0xf8, 0x86, 0x41));
export const expect = { state: 'ready', language: 'pclxl', pages: 0, errors: 1, diagnostics: ['xlAttribute'] };
