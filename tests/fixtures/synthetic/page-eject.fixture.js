/** Page eject rules (IG 5-6 FF; IG 6-4 Esc E ejects only a marked page). */
import { job, cmd, esc, softFont, block } from '../../helpers/pcl-builder.js';

export const description = 'FF always ejects; Esc E and page size change eject only marked pages';
export const bytes = job(
  softFont(1, {}, { 65: block(10, 10) }), cmd('(', 1, 'X'),
  'A\f', // page 1
  '\f', // page 2 (empty, FF still ejects)
  esc('E'), // nothing marked: no page
  cmd('(', 1, 'X'), 'A', cmd('&l', 3, 'A'), // page 3 ejected by page size change
  'A', // page 4 ejected by the final Esc E
);
export const expect = { pages: 4, fonts: 1, errors: 0, pageSizes: [26, 26, 26, 3] };
