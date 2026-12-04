/** A file without PCL is rejected as "not PCL" (FR-090). */
import { bytes as cat } from '../../helpers/pcl-builder.js';

export const description = 'a plain text file';
export const bytes = cat('This is a plain text file.\nIt has no escape sequences.\n');
export const expect = { state: 'rejected', language: 'unknown', pages: 0, errors: 1, diagnostics: ['notPcl'] };
