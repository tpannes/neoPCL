/** Monochrome Print Mode `Esc&b#M` (C5TRM 4-18) and Finish Mode `Esc&b#F` (CG 2-117) are known commands. */
import { job, cmd } from '../../helpers/pcl-builder.js';

export const description = 'the Color TRM codes for monochrome and finish mode are recognized';
export const bytes = job(cmd('&b', 1, 'M'), cmd('&b', 1, 'F'), cmd('*c', 10, 'a', 10, 'b', 0, 'P'), '\f');
export const expect = { pages: 1, errors: 0, summary: { counts: { error: 0, warning: 0, info: 0 } } };
