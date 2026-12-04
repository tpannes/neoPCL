/** Text in IBM 850 through a font with a private symbol set: the code page is detected (FR-071). */
import { job, papyrusText } from '../../helpers/pcl-builder.js';
import { codePageTable } from '../../../src/lib/codepages/index.js';

export const description = 'German text in IBM 850 is detected as ibm-850';
export const bytes = job(papyrusText(1, 1024, [
  'Sehr geehrte Frau Müller,',
  'Ihre Rechnung über 125,00 € ist am 15.01. fällig.',
  'Die Größe der Lieferung entspricht Ihrer Bestellung.',
  'Gutschrift 10,00 €, Gebühr 2,50 €.',
  'Mit freundlichen Grüßen Ihre Kundenbetreuung',
], codePageTable('ibm-850'), { name: 'TIBM850' }), '\f');
export const expect = {
  pages: 1,
  errors: 0,
  encodings: [{ font: 'TIBM850', codePage: 'ibm-850', reason: 'detected' }],
  text: [{ page: 1, contains: ['Sehr geehrte Frau Müller,', 'Ihre Rechnung über 125,00 ? ist am 15.01. fällig.', 'Mit freundlichen Grüßen'] }],
  search: [{ query: 'muller', hits: 1 }, { query: 'GRÖSSE', hits: 1 }, { query: 'ihre', hits: 3 }, { query: 'geb', hits: 1 }],
};
