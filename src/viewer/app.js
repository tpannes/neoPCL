/**
 * Viewer start-up: loads the interface language, starts the PCL worker and connects the
 * application frame (<neopcl-app>).
 */

import { initI18n } from './i18n/i18n.js';
import { WorkerClient } from './worker-client.js';
import { onLaunchFiles } from './file-open.js';
import './components/app-shell.js';

/**
 * Starts the viewer.
 * @returns {Promise<void>} Resolves when the interface is ready.
 */
async function start() {
  await initI18n();
  const client = new WorkerClient();
  const app = document.querySelector('neopcl-app');
  await app.attach(client);
  // Files opened by double-click in the installed app (one window per launch).
  onLaunchFiles((files) => app.openFiles(files));
}

start().catch((error) => {
  document.body.textContent = `neoPCL could not start: ${error?.message ?? error}`;
});
