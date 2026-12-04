/** PCL XL jobs are detected and rejected with a message naming the language (FR-090). */
import { bytes as cat, UEL, pjl } from '../../helpers/pcl-builder.js';

export const description = 'a PJL-wrapped PCL XL stream';
export const bytes = cat(UEL, pjl('JOB'), pjl('ENTER LANGUAGE=PCLXL'), ') HP-PCL XL;3;0;Comment\r\n', Uint8Array.of(0xc0, 0x00, 0xf8, 0x86, 0x41));
export const expect = { state: 'rejected', language: 'pclxl', pages: 0, errors: 1, diagnostics: ['unsupportedLanguage'] };
