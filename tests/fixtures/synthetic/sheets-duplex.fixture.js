/** Duplex from PCL (`Esc&l1S`): two pages per sheet (IG 6-4). */
import { job, cmd } from '../../helpers/pcl-builder.js';

const mark = [cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 10, 'a', 10, 'b', 0, 'P')];
export const description = 'three duplex pages form two sheets';
export const bytes = job(cmd('&l', 1, 'S'), mark, '\f', mark, '\f', mark, '\f');
export const expect = { pages: 3, sheets: 2, errors: 0 };
