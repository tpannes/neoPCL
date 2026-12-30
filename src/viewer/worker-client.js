/**
 * Worker client: the viewer's side of the PCL worker protocol
 * (contracts/worker-protocol.md). Turns requests into Promises and forwards worker events.
 */

/**
 * Connection to the PCL worker.
 */
export class WorkerClient {
  /**
   * Starts the PCL worker.
   * @param {URL|string} [url] Worker script; defaults to worker/pcl-worker.js next to this file.
   */
  constructor(url = new URL('./worker/pcl-worker.js', import.meta.url)) {
    this.worker = new Worker(url, { type: 'module' });
    this.nextId = 1;
    /** True once the worker sent a message. */
    this.alive = false;
    /** Error text of a worker that did not start, else null. @type {string|null} */
    this.failed = null;
    /** @type {Map<number, {resolve: Function, reject: Function}>} */
    this.pending = new Map();
    /** @type {Map<string, Set<Function>>} */
    this.listeners = new Map();
    this.worker.addEventListener('message', (e) => this.#onMessage(e.data));
    this.worker.addEventListener('error', (e) => this.#onError(e.message || 'worker error')); // the text is empty if the script did not load
  }

  /**
   * The worker failed: every open request is rejected, since its answer may never come. A worker
   * that never answered did not start; later requests to it fail at once.
   * @param {string} message Error text.
   * @returns {void}
   */
  #onError(message) {
    if (!this.alive) this.failed = message;
    const open = [...this.pending.values()];
    this.pending.clear();
    for (const { reject } of open) reject(Object.assign(new Error(message), { name: 'WorkerError' }));
    this.#emit('error', { message });
  }

  /**
   * Handles a message from the worker: a response or an event.
   * @param {object} message Message data.
   * @returns {void}
   */
  #onMessage(message) {
    this.alive = true;
    if (message.event) {
      this.#emit(message.event, message);
      return;
    }
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    if (message.ok) entry.resolve(message.result);
    else entry.reject(Object.assign(new Error(message.error.message), message.error));
  }

  /**
   * Notifies event listeners.
   * @param {string} name Event name.
   * @param {object} data Event data.
   * @returns {void}
   */
  #emit(name, data) {
    for (const handler of this.listeners.get(name) ?? []) handler(data);
  }

  /**
   * Calls a library method in the worker with normal priority.
   * @param {string} method Method name (`open`, `cancel` or `job.<method>`).
   * @param {...any} args Arguments (must be structured-clone-safe).
   * @returns {Promise<any>} The result.
   */
  call(method, ...args) {
    return this.request({ method, args });
  }

  /**
   * Sends a request with options.
   * @param {{method: string, args?: any[], priority?: 'high'|'normal'|'low'}} request Request.
   * @returns {Promise<any> & {requestId: number}} The result; `requestId` can be passed to cancel().
   */
  request({ method, args = [], priority = 'normal' }) {
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => {
      if (this.failed !== null) {
        reject(Object.assign(new Error(this.failed), { name: 'WorkerError' }));
        return;
      }
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, method, args, priority });
    });
    promise.requestId = id;
    return promise;
  }

  /**
   * Cancels a request that has not started yet. An export under way (`job.exportPdf`,
   * `job.blankPages`) ends after the page it is at.
   * @param {number} requestId Id from request().requestId.
   * @returns {Promise<boolean>} True if the request was cancelled.
   */
  cancel(requestId) {
    return this.call('cancel', requestId);
  }

  /**
   * Subscribes to worker events ('progress', 'diagnostic', 'page', 'ready', 'pagesInvalidated', 'error').
   * @param {string} name Event name.
   * @param {(data: object) => void} handler Called for each event.
   * @returns {() => void} Function that removes the subscription.
   */
  on(name, handler) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(handler);
    return () => this.listeners.get(name).delete(handler);
  }
}
