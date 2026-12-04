/** Text without any font selection prints in the default font, Courier 12 pt (IG 9-3). */
import { job } from '../../helpers/pcl-builder.js';

export const description = 'default font is Courier, drawn with Liberation Mono';
export const bytes = job('Hello\f');
export const expect = {
  pages: 1,
  errors: 0,
  requested: [{ typeface: 4099, substitute: 'Liberation Mono', pages: [1] }],
};
