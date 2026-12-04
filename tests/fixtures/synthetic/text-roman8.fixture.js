/** A font with a known symbol set decodes through it without detection (FR-071). */
import { job, papyrusText } from '../../helpers/pcl-builder.js';
import { unicodeTable } from '../../../src/lib/fonts/symbol-sets.js';

export const description = 'text in an HP Roman-8 (8U) font is decoded through the symbol set';
export const bytes = job(papyrusText(1, 277, [
  'Sehr geehrte Frau Müller,',
  'Ihre Rechnung über 125,00 € ist am 15.01. fällig.',
  'Die Größe der Lieferung entspricht Ihrer Bestellung.',
  'Gutschrift 10,00 €, Gebühr 2,50 €.',
  'Mit freundlichen Grüßen Ihre Kundenbetreuung',
], unicodeTable(277), { name: 'ROMAN8' }), '\f');
export const expect = {
  pages: 1,
  errors: 0,
  encodings: [{ font: 'ROMAN8', codePage: null, symbolSet: '8U', reason: 'symbolSet' }],
  text: [{ page: 1, contains: ['Sehr geehrte Frau Müller,', 'Mit freundlichen Grüßen'] }],
  search: [{ query: 'Grüße', hits: 1 }],
};
