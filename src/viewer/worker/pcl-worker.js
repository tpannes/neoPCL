/**
 * PCL worker: hosts the library off the main thread (contracts/worker-protocol.md).
 *
 * Requests run one after another, the `high` lane first (pages in view, hit tests), then
 * `normal` and `low` (thumbnails, command lists, exports). Opening a job runs beside the queue so
 * pages can be drawn while the rest of the job is still being indexed (R16); its last step, which
 * may lay the job out again, runs in the queue, so no request sees a job halfway through it.
 */

import { buildIndex } from '../../lib/pcl/index-builder.js';
import { detectLanguage } from '../../lib/detect.js';
import { Job, pageInfo, parseUserFonts } from '../../lib/job.js';
import { openJob, fromBlob, jobLanguage, leadingNulls, comparePages, compareJobs, matchPages, pageSignature } from '../../lib/index.js';

/**
 * Decodes a JPEG block of a PCL XL image with the browser's decoder (research X7).
 * @param {Uint8Array} bytes JPEG data.
 * @returns {Promise<{width: number, height: number, pixels: Uint8ClampedArray}|null>} RGBA
 *   pixels, or null if the data cannot be decoded.
 */
async function decodeJpeg(bytes) {
  try {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return { width: img.width, height: img.height, pixels: img.data };
  } catch {
    return null;
  }
}

/** @type {Map<number, Job>} */
const jobs = new Map();
let nextJobId = 1;
/** @type {Map<number, number[]>} How often each diagnostic of a job had been found when it was sent. */
const sent = new Map();
/** @type {Map<number, AbortController>} Stops the indexing of a job that is closed. */
const indexing = new Map();
/**
 * Requests, and own steps of the worker (`run`, without an answer).
 * @type {{id?: number, method?: string, args?: any[], run?: () => Promise<void>, priority: string}[]}
 */
const queue = [];
let running = false;
/** Methods that work through many pages and can be cancelled between two of them. */
const LONG = new Set(['job.blankPages', 'job.exportPdf']);
/** @type {{id: number, abort: AbortController}|null} The request of these methods being run. */
let current = null;
const RANK = { high: 0, normal: 1, low: 2 };

self.addEventListener('message', (e) => {
  const m = e.data;
  if (m.method === 'cancel') {
    const i = queue.findIndex((q) => q.id === m.args[0]);
    if (i >= 0) {
      const [dropped] = queue.splice(i, 1);
      post({ id: dropped.id, ok: false, error: { name: 'AbortError', message: 'cancelled' } });
    }
    const stop = i < 0 && current !== null && current.id === m.args[0];
    if (stop) current.abort.abort();
    post({ id: m.id, ok: true, result: i >= 0 || stop });
    return;
  }
  if (m.method === 'open') {
    open(m).catch((error) => post({ id: m.id, ok: false, error: { name: error.name, message: error.message } }));
    return;
  }
  queue.push(m);
  pump();
});

/**
 * Posts a message, transferring pixel buffers.
 * @param {object} message Message.
 * @returns {void}
 */
function post(message) {
  const transfer = [];
  const r = message.result;
  if (r && r.pixels?.buffer) transfer.push(r.pixels.buffer);
  // page comparisons: the two pages and the overlay
  for (const img of [r?.left, r?.right, r?.overlay]) if (img?.pixels?.buffer && !transfer.includes(img.pixels.buffer)) transfer.push(img.pixels.buffer);
  if (r instanceof Uint8Array) transfer.push(r.buffer);
  self.postMessage(message, transfer);
}

/**
 * Sends the diagnostics of a job that are new, or that were found again, since they were last
 * sent; `index` is their place in the job's list.
 * @param {number} jobId Job id.
 * @returns {void}
 */
function sendDiagnostics(jobId) {
  const job = jobs.get(jobId);
  if (!job) return;
  if (!sent.has(jobId)) sent.set(jobId, []);
  const counts = sent.get(jobId);
  // while indexing, repeats are not sent one by one: the viewer asks for the whole list at its end
  const from = job.state === 'indexing' ? counts.length : 0;
  job.ix.diagnostics.items.slice(from).forEach((d, i) => {
    const index = from + i;
    if (counts[index] === d.count) return;
    counts[index] = d.count;
    post({ event: 'diagnostic', jobId, index, diagnostic: d });
  });
}

/**
 * Opens a job: answers with the job id at once, then sends page, progress, diagnostic and
 * ready events while indexing.
 * @param {{id: number, args: any[]}} m Request: [blob, name, { userFonts, encodingOverrides, hideTestPrint }?]
 *   (worker-protocol.md; a plain array of user fonts is accepted as well).
 * @returns {Promise<void>} Done when indexing is complete.
 */
async function open(m) {
  const [blob, name, options] = m.args;
  const opts = Array.isArray(options) ? { userFonts: options } : options ?? {};
  const { fonts: userFonts } = parseUserFonts(opts.userFonts ?? []);
  const encodingOverrides = opts.encodingOverrides ?? {};
  const source = fromBlob(blob, name);
  const jobId = nextJobId++;
  const det = detectLanguage(await source.read(await leadingNulls(source), 4096));
  if (det.language !== 'pcl5' && det.language !== 'pclxl' && !det.viaPjl) {
    const job = await openJob(source, { name, decodeJpeg, encodingOverrides });
    jobs.set(jobId, job);
    post({ id: m.id, ok: true, result: { jobId } });
    // the viewer asks for the list of a job that is ready
    sent.set(jobId, job.ix.diagnostics.items.map((d) => d.count));
    post({ event: 'ready', jobId, summary: job.summary() });
    return;
  }
  let job = null;
  const abort = new AbortController();
  let lastProgress = 0;
  const build = () => buildIndex(source, {
    fonts: { user: userFonts },
    signal: abort.signal,
    onStart: (index) => {
      job = new Job(source, index, { name, state: 'indexing', userFonts, language: det.language, decodeJpeg, hideTestPrint: opts.hideTestPrint === true });
      job.setEncodings(encodingOverrides);
      jobs.set(jobId, job);
      indexing.set(jobId, abort);
      post({ id: m.id, ok: true, result: { jobId } });
    },
    onPage: (page) => post({ event: 'page', jobId, page: pageInfo(page) }),
    onProgress: ({ bytes, total }) => {
      const now = Date.now();
      if (now - lastProgress > 100 || bytes >= total) {
        lastProgress = now;
        post({ event: 'progress', jobId, done: bytes, total });
        sendDiagnostics(jobId);
      }
    },
  });
  try {
    await build();
  } catch (error) {
    // before the answer the request fails; a job closed meanwhile needs nothing more
    if (!job) throw error;
    if (abort.signal.aborted) return;
    // the file cannot be read any more: the job ends with the pages found so far
    job.ix.diagnostics.add('truncated', `The rest of the job could not be read: ${error.message}`, { offset: job.ix.commands.length ? job.ix.commands.row(job.ix.commands.length - 1).offset : 0, severity: 'error' });
  }
  queue.push({ run: () => finish(jobId, job, det), priority: 'high' });
  pump();
}

/**
 * Finishes the opening of a job once it is indexed: its language and state, the layout with the
 * user fonts set meanwhile, and the ready event. Runs in the queue, like every request.
 * @param {number} jobId Job id.
 * @param {Job} job Job.
 * @param {{language: string, viaPjl?: boolean}} det Language detected from the job's start.
 * @returns {Promise<void>} Done when the job is ready.
 */
async function finish(jobId, job, det) {
  indexing.delete(jobId);
  if (jobs.get(jobId) !== job) return; // closed meanwhile
  const { language, state } = jobLanguage(job.ix, det.language);
  job.language = language;
  job.state = state;
  if (state === 'rejected' && det.viaPjl && !job.ix.diagnostics.items.some((d) => d.code === 'unsupportedLanguage')) {
    job.ix.diagnostics.add('unsupportedLanguage', `The job is in ${det.language.toUpperCase()}, which neoPCL cannot show`, { offset: 0, params: { language: det.language } });
  }
  // page texts decoded while indexing used a provisional code page choice
  job.textCache.clear();
  // user fonts that changed while indexing may move page breaks
  const relaid = state !== 'rejected' && job.layoutStale ? await job.relayout() : null;
  sendDiagnostics(jobId);
  if (relaid?.pagesChanged) post({ event: 'pagesChanged', jobId, pages: job.pages() });
  post({ event: 'ready', jobId, summary: job.summary() });
  if (relaid?.pagesInvalidated.length && !relaid.pagesChanged) post({ event: 'pagesInvalidated', jobId, pages: relaid.pagesInvalidated });
}

/**
 * Runs queued requests, highest lane first.
 * @returns {Promise<void>} Resolves when the queue is empty.
 */
async function pump() {
  if (running) return;
  running = true;
  while (queue.length) {
    let best = 0;
    for (let i = 1; i < queue.length; i++) if (RANK[queue[i].priority] < RANK[queue[best].priority]) best = i;
    const [m] = queue.splice(best, 1);
    current = LONG.has(m.method) ? { id: m.id, abort: new AbortController() } : null;
    try {
      if (m.run) await m.run();
      else {
        const result = await handle(m);
        // problems found while drawing pages (PCL XL)
        for (const jobId of jobs.keys()) sendDiagnostics(jobId);
        post({ id: m.id, ok: true, result });
      }
    } catch (error) {
      if (m.run) post({ event: 'error', message: error.message ?? String(error) });
      else post({ id: m.id, ok: false, error: { name: error.name ?? 'Error', message: error.message ?? String(error) } });
    }
    current = null;
    await new Promise((r) => setTimeout(r, 0)); // let new requests and cancels arrive
  }
  running = false;
}

/**
 * Compares a page of one open job with a page of another (page-compare.js).
 * @param {any[]} args [leftJobId, leftPage, rightJobId, rightPage, options]; a page number of 0
 *   (or a page the job does not have) stands for a missing page.
 * @returns {Promise<object>} The comparison.
 */
async function compare([leftId, leftPage, rightId, rightPage, options]) {
  const side = (id, n) => {
    const job = jobs.get(id);
    if (!job) throw new RangeError(`job ${id} is not open`);
    return n >= 1 && n <= job.ix.pages.length ? { job, page: n } : null;
  };
  return comparePages(side(leftId, leftPage), side(rightId, rightPage), options ?? {});
}

/**
 * Compares the facts of two open jobs (text-compare.js compareJobs).
 * @param {number[]} args [leftJobId, rightJobId].
 * @returns {object[]} The facts side by side.
 */
function compareJobFacts([leftId, rightId]) {
  const job = (id) => {
    const j = jobs.get(id);
    if (!j) throw new RangeError(`job ${id} is not open`);
    return j;
  };
  return compareJobs(job(leftId), job(rightId));
}

/**
 * Reads what matching needs of a page (page-match.js keeps it), so that a long job is read page
 * by page and drawing requests come in between.
 * @param {any[]} args [jobId, page, { ignore }?]: the areas left out of the comparison.
 * @returns {Promise<void>} Resolves when the page is read.
 */
async function readPage([jobId, n, options]) {
  const job = jobs.get(jobId);
  if (!job) throw new RangeError(`job ${jobId} is not open`);
  await pageSignature(job, n, options ?? {});
}

/**
 * Matches the pages of two open jobs by their content.
 * @param {any[]} args [leftJobId, rightJobId, { ignore }?]: the areas left out of the comparison.
 * @returns {Promise<{left: number, right: number}[]>} Page pairs (page-match.js matchPages).
 */
async function match([leftId, rightId, options]) {
  const sides = [];
  for (const id of [leftId, rightId]) {
    const job = jobs.get(id);
    if (!job) throw new RangeError(`job ${id} is not open`);
    const signatures = [];
    for (let n = 1; n <= job.ix.pages.length; n++) signatures.push(await pageSignature(job, n, options ?? {}));
    sides.push(signatures);
  }
  return matchPages(sides[0], sides[1]);
}

/**
 * Calls a job method.
 * @param {{method: string, args: any[]}} m Request: `job.<method>` with the job id first.
 * @returns {Promise<any>} Result.
 */
async function handle(m) {
  if (m.method === 'compare.pages') return compare(m.args);
  if (m.method === 'compare.jobs') return compareJobFacts(m.args);
  if (m.method === 'compare.readPage') return readPage(m.args);
  if (m.method === 'compare.match') return match(m.args);
  if (!m.method.startsWith('job.')) throw new TypeError(`unknown method ${m.method}`);
  const name = m.method.slice(4);
  const [jobId, ...args] = m.args;
  const job = jobs.get(jobId);
  if (!job) throw new RangeError(`job ${jobId} is not open`);
  if (name === 'close') {
    jobs.delete(jobId);
    sent.delete(jobId);
    indexing.get(jobId)?.abort();
    indexing.delete(jobId);
    return job.close();
  }
  if (typeof job[name] !== 'function' || name.startsWith('#')) throw new TypeError(`unknown job method ${name}`);
  if (LONG.has(m.method)) args[1] = { ...args[1], signal: current?.abort.signal };
  const result = await job[name](...args);
  // pages that begin or end elsewhere (user fonts with other widths)
  if (name === 'setUserFonts' && result.pagesChanged) {
    post({ event: 'pagesChanged', jobId, pages: job.pages(), summary: job.summary() });
    return result;
  }
  // pages to draw again (user fonts) or whose text is decoded again (code pages)
  if ((name === 'setUserFonts' || name === 'setEncoding' || name === 'setEncodings') && result.pagesInvalidated.length) {
    post({ event: 'pagesInvalidated', jobId, pages: result.pagesInvalidated, textOnly: result.text === true });
  }
  return result;
}
