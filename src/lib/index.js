/**
 * neoPCL library: opens PCL 5 and PCL XL print jobs and draws their pages, without any DOM access
 * (constitution Principle II). The viewer uses it inside a Web Worker; tests import it in Node.
 */

import { buildIndex } from './pcl/index-builder.js';
import { detectLanguage } from './detect.js';
import { Job, pageInfo, parseUserFonts } from './job.js';
import { DiagnosticList } from './diagnostics.js';
import { CommandIndex } from './pcl/command-index.js';
import { ResourceStore } from './pcl/resource-store.js';
import { PjlState } from './pjl/pjl.js';

export { fromBytes, fromBlob, fromNodeFile } from './io/byte-source.js';
export { VERSION } from '../version.js';
export { setFontLoader } from './fonts/substitutes.js';

/**
 * Feature switch of PCL XL pages (feature 002, tasks T011/T034): while false, jobs that start
 * in PCL XL are rejected as before; the index still lists their operators.
 */
export const XL_PAGES = true;

/**
 * Opens a job: detects its language and builds its index.
 * @param {import('./io/byte-source.js').ByteSource} source The job's bytes.
 * @param {{name?: string, onProgress?: (p: object) => void, onPage?: (page: object) => void,
 *   signal?: AbortSignal, userFonts?: object[],
 *   decodeJpeg?: (bytes: Uint8Array) => Promise<{width: number, height: number, pixels: Uint8ClampedArray}|null>}} [options]
 *   Callbacks, the user fonts (see Job.setUserFonts) and the JPEG decoder for PCL XL images
 *   (the browser's; without it JPEG blocks are reported and left white).
 * @returns {Promise<Job>} The opened job; a job in another language resolves with
 *   `state: 'rejected'`.
 */
export async function openJob(source, options = {}) {
  const head = await source.read(0, 4096);
  const det = detectLanguage(head);
  const xlOk = det.language === 'pclxl' && XL_PAGES;
  if (det.language !== 'pcl5' && !xlOk) {
    const diagnostics = new DiagnosticList();
    if (det.language === 'unknown') diagnostics.add('notPcl', 'The file does not contain PCL', { offset: 0, params: { reason: det.reason } });
    else diagnostics.add('unsupportedLanguage', `The job is in ${det.language.toUpperCase()}, which neoPCL cannot show`, { offset: 0, params: { language: det.language } });
    const empty = { commands: new CommandIndex(16), store: new ResourceStore(), pjl: new PjlState(), pages: [], diagnostics, size: source.size };
    return new Job(source, empty, { name: options.name, state: 'rejected', language: det.language });
  }
  const { fonts: userFonts } = parseUserFonts(options.userFonts);
  const index = await buildIndex(source, {
    fonts: { user: userFonts },
    onProgress: options.onProgress,
    onPage: options.onPage ? (p) => options.onPage(pageInfo(p)) : undefined,
    signal: options.signal,
  });
  const { language, state } = jobLanguage(index, det.language);
  return new Job(source, index, { name: options.name, userFonts, language, state, decodeJpeg: options.decodeJpeg });
}

/**
 * Language and state of an indexed job (data-model.md "Job"): 'pcl5', 'pclxl' or 'mixed' from
 * the languages of its pages; a job entirely in the PCL XL ASCII binding stays rejected.
 * @param {{pages: object[], xlStreams: object[]}} index Index.
 * @param {string} detected Language detected from the job's start.
 * @returns {{language: string, state: 'ready'|'rejected'}} Language and state.
 */
export function jobLanguage(index, detected) {
  const langs = new Set(index.pages.map((p) => p.language ?? 'pcl5'));
  const language = langs.size > 1 ? 'mixed' : langs.has('pclxl') ? 'pclxl' : detected === 'pclxl' ? 'pclxl' : 'pcl5';
  const asciiOnly = detected === 'pclxl' && index.pages.length === 0 && index.xlStreams.length > 0
    && index.xlStreams.every((s) => s.binding !== 'binary-low' && s.binding !== 'binary-high');
  return { language, state: asciiOnly ? 'rejected' : 'ready' };
}
