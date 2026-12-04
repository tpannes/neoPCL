/**
 * Loads the synthetic fixtures: every tests/fixtures/synthetic/<name>.fixture.js exports `bytes`
 * (the job, built with tests/helpers/pcl-builder.js), a `description` and `expect`.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FIXTURE_DIR } from '../helpers/pcl-builder.js';

/**
 * Imports all fixtures.
 * @returns {Promise<{name: string, bytes: Uint8Array, description: string, expect: object}[]>}
 *   Fixtures sorted by name.
 */
export async function loadFixtures() {
  const names = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.fixture.js')).sort();
  const out = [];
  for (const f of names) {
    const m = await import(pathToFileURL(join(FIXTURE_DIR, f)).href);
    out.push({ name: f.replace(/\.fixture\.js$/, ''), bytes: m.bytes, description: m.description, expect: m.expect });
  }
  return out;
}
