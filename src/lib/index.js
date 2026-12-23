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
export { comparePages, diffImages, COMPARE_DPI } from './compare/page-compare.js';
export { matchPages, pageSignature } from './compare/page-match.js';
export { compareTexts, compareJobs, comparePageFacts, pageWords, diffWords } from './compare/text-compare.js';

/**
 * Opens a job: detects its language and builds its index.
 * @param {import('./io/byte-source.js').ByteSource} source The job's bytes.
 * @param {{name?: string, onProgress?: (p: object) => void, onPage?: (page: object) => void,
 *   signal?: AbortSignal, userFonts?: object[], encodingOverrides?: Record<string, string>,
 *   hideTestPrint?: boolean,
 *   decodeJpeg?: (bytes: Uint8Array) => Promise<{width: number, height: number, pixels: Uint8ClampedArray}|null>}} [options]
 *   Callbacks, the user fonts (see Job.setUserFonts), the code pages chosen per font name (see
 *   Job.setEncodings), whether the test print is hidden (see Job.setHideTestPrint) and the JPEG
 *   decoder for PCL XL images (the browser's; without it JPEG blocks are reported and left white).
 * @returns {Promise<Job>} The opened job; a job in another language resolves with
 *   `state: 'rejected'`.
 */
export async function openJob(source, options = {}) {
  const det = detectLanguage(await source.read(await leadingNulls(source), 4096));
  if (det.language !== 'pcl5' && det.language !== 'pclxl' && !det.viaPjl) {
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
  if (state === 'rejected' && det.viaPjl && !index.diagnostics.items.some((d) => d.code === 'unsupportedLanguage')) {
    index.diagnostics.add('unsupportedLanguage', `The job is in ${det.language.toUpperCase()}, which neoPCL cannot show`, { offset: 0, params: { language: det.language } });
  }
  const job = new Job(source, index, { name: options.name, userFonts, language, state, decodeJpeg: options.decodeJpeg, hideTestPrint: options.hideTestPrint });
  if (options.encodingOverrides) job.setEncodings(options.encodingOverrides);
  return job;
}

/**
 * Number of null bytes at the start of a job (drivers may send some before it, e.g. CUPS
 * rastertopclx with cupsInitialNulls); the language is detected from the first other byte, the
 * offsets of the job stay those of the file. At most 1 MB is skipped.
 * @param {import('./io/byte-source.js').ByteSource} source The job's bytes.
 * @returns {Promise<number>} Offset of the first byte that is not 0.
 */
export async function leadingNulls(source) {
  const limit = Math.min(source.size, 1 << 20);
  let at = 0;
  while (at < limit) {
    const block = await source.read(at, Math.min(65536, limit - at));
    if (!block.length) break;
    const i = block.findIndex((b) => b !== 0);
    if (i >= 0) return at + i;
    at += block.length;
  }
  return 0;
}

/**
 * Language and state of an indexed job (data-model.md "Job"): 'pcl5', 'pclxl' or 'mixed' from
 * the languages of its pages; a job entirely in the PCL XL ASCII binding stays rejected, and so
 * does a job whose PJL header enters another language (FR-090) and that has no PCL page.
 * @param {{pages: object[], xlStreams: object[]}} index Index.
 * @param {string} detected Language detected from the job's start.
 * @returns {{language: string, state: 'ready'|'rejected'}} Language and state.
 */
export function jobLanguage(index, detected) {
  if (detected !== 'pcl5' && detected !== 'pclxl' && index.pages.length === 0) {
    return { language: detected, state: 'rejected' };
  }
  const langs = new Set(index.pages.map((p) => p.language ?? 'pcl5'));
  const language = langs.size > 1 ? 'mixed' : langs.has('pclxl') ? 'pclxl' : detected === 'pclxl' ? 'pclxl' : 'pcl5';
  const asciiOnly = detected === 'pclxl' && index.pages.length === 0 && index.xlStreams.length > 0
    && index.xlStreams.every((s) => s.binding !== 'binary-low' && s.binding !== 'binary-high');
  return { language, state: asciiOnly ? 'rejected' : 'ready' };
}
