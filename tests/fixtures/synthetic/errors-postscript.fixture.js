/** PostScript jobs are detected and rejected with a message naming the language (FR-090). */
import { bytes as cat } from '../../helpers/pcl-builder.js';

export const description = 'a PostScript file';
export const bytes = cat('%!PS-Adobe-3.0\n%%Pages: 1\n/Helvetica findfont 12 scalefont setfont\n72 720 moveto (Hello) show showpage\n');
export const expect = { state: 'rejected', language: 'postscript', pages: 0, errors: 1, diagnostics: ['unsupportedLanguage'] };
