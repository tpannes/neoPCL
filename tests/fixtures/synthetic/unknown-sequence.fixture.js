/** Unknown escape sequences are delimited by syntax and reported with their offset. */
import { job, cmd } from '../../helpers/pcl-builder.js';

export const description = 'an unknown parameterized sequence does not disturb the following text';
export const bytes = job(cmd('&~', 12, 'Q'), cmd('*c', 10, 'a', 10, 'b', 0, 'P'), '\f');
export const expect = { pages: 1, errors: 0, diagnostics: ['unknownSequence'] };
