/** HP-GL/2 blocks are skipped and reported (feature scope). */
import { job, cmd, esc } from '../../helpers/pcl-builder.js';

export const description = 'an HP-GL/2 block is one command and one info diagnostic';
export const bytes = job(cmd('%', 0, 'B'), 'IN;SP1;PD100,100;', cmd('%', 0, 'A'), cmd('*c', 10, 'a', 10, 'b', 0, 'P'), '\f', esc('E'));
export const expect = { pages: 1, errors: 0, diagnostics: ['hpgl2Skipped'] };
