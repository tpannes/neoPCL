/** Macros: define, call, and an overlay drawn at every eject (IG chapter 12). */
import { job, cmd, macro } from '../../helpers/pcl-builder.js';

export const description = 'macro 7 draws a rectangle; called once, then enabled as overlay on two pages';
export const bytes = job(
  macro(7, cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 60, 'a', 60, 'b', 0, 'P')),
  cmd('&f', 7, 'y', 3, 'X'), // call
  cmd('*p', 600, 'x', 600, 'Y'), cmd('*c', 30, 'a', 30, 'b', 0, 'P'), '\f',
  cmd('&f', 7, 'y', 4, 'X'), // enable overlay
  cmd('*p', 600, 'x', 600, 'Y'), cmd('*c', 30, 'a', 30, 'b', 0, 'P'), '\f',
  cmd('*p', 600, 'x', 600, 'Y'), cmd('*c', 30, 'a', 30, 'b', 0, 'P'), '\f',
);
export const expect = {
  pages: 3,
  macros: 1,
  errors: 0,
  pixels: [
    { page: 1, x: 142 + 50, y: 300 + 50, rgb: [0, 0, 0] },
    { page: 2, x: 142 + 50, y: 300 + 50, rgb: [0, 0, 0] },
    { page: 3, x: 142 + 50, y: 300 + 50, rgb: [0, 0, 0] },
  ],
};
