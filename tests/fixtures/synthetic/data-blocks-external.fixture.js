/**
 * Data blocks of commands that the HP references at hand do not describe, taken from
 * PCLParaphernalia: Define Logical Page (`Esc&a#W`) and Palette Configuration (`Esc*d#W`).
 */
import { job, cmd, withData } from '../../helpers/pcl-builder.js';

export const description = 'an Esc E inside the data of Esc&a#W is not executed, Esc*d#W data is not printed';
export const bytes = job(
  cmd('*c', 100, 'a', 100, 'b', 0, 'P'),
  withData('&a', 'W', new Uint8Array([0x1b, 0x45, 0x41, 0x42])),
  withData('*d', 'W', new Uint8Array([0x41, 0x42, 0x43, 0x44, 0x45, 0x46])),
  cmd('*p', 600, 'x', 0, 'Y'), cmd('*c', 100, 'a', 100, 'b', 0, 'P'), '\f',
);
// A reset from the data would eject the first rectangle on a page of its own.
export const expect = { pages: 1, errors: 0 };
