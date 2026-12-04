/** Intellifont soft fonts are not drawn and are reported (IG 10-6 format 10). */
import { job, cmd, withData, fontHeader } from '../../helpers/pcl-builder.js';

const h = fontHeader();
h[2] = 10;
export const description = 'an Intellifont header is reported as unsupported';
export const bytes = job(cmd('*c', 9, 'D'), withData(')s', 'W', h), cmd('(', 9, 'X'), 'A\f');
export const expect = { pages: 1, diagnostics: ['unsupportedFontFormat'] };
