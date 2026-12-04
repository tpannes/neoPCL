/**
 * neoPCL library: opens PCL 5 print jobs and draws their pages, without any DOM access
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
 * Opens a job: detects its language and builds its index.
 * @param {import('./io/byte-source.js').ByteSource} source The job's bytes.
 * @param {{name?: string, onProgress?: (p: object) => void, onPage?: (page: object) => void,
 *   signal?: AbortSignal, userFonts?: object[]}} [options] Callbacks, and the user fonts (see
 *   Job.setUserFonts).
 * @returns {Promise<Job>} The opened job; a job in another language resolves with
 *   `state: 'rejected'`.
 */
export async function openJob(source, options = {}) {
  const head = await source.read(0, 4096);
  const det = detectLanguage(head);
  if (det.language !== 'pcl5') {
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
  return new Job(source, index, { name: options.name, userFonts });
}
