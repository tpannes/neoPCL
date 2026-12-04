/** A job that ends inside a font header is reported as truncated (FR-061, Principle I). */
import { bytes as cat, UEL, pjl, esc, cmd, fontHeader } from '../../helpers/pcl-builder.js';

export const description = 'the font header announces 64 bytes but the job ends after 20';
export const bytes = cat(UEL, pjl('ENTER LANGUAGE=PCL'), esc('E'), cmd('*c', 5, 'D'), '\x1b)s64W', fontHeader().subarray(0, 20));
export const expect = { pages: 0, fonts: 0, diagnostics: ['truncated'] };
