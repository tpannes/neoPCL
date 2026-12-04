/**
 * Locale files (FR-080, adapted from neoAFP): all eight interface languages are listed, and every
 * language has every English key with the same placeholders and plural choices.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'viewer', 'locales');
const LANGUAGES = ['en', 'de', 'fr', 'es', 'it', 'nl', 'zh-Hans', 'ja'];

/**
 * Reads a JSON file of the locales folder.
 * @param {string} name File name.
 * @returns {Promise<object>} Parsed content.
 */
async function json(name) {
  return JSON.parse(await readFile(join(DIR, name), 'utf8'));
}

/**
 * Lists the placeholders of a message: `{name}` and the number of plural choices `{name|…}`.
 * @param {string} text Message.
 * @returns {string[]} Sorted placeholder names (plural choices as "name|").
 */
function placeholders(text) {
  return [...text.matchAll(/\{(\w+)(\|[^}]*)?\}/g)].map((m) => (m[2] ? `${m[1]}|` : m[1])).sort();
}

const index = await json('index.json');
const en = await json('en.json');

test('all eight languages are listed, English is the fallback and complete', () => {
  assert.deepEqual([...index.languages].sort(), [...LANGUAGES].sort());
  assert.equal(index.fallback, 'en');
  for (const [key, value] of Object.entries(en.messages)) {
    assert.ok(typeof value === 'string' && value.trim() !== '', `en.json: empty value for ${key}`);
  }
});

for (const tag of LANGUAGES.filter((l) => l !== 'en')) {
  test(`${tag}.json has every key with the same placeholders`, async () => {
    const locale = await json(`${tag}.json`);
    assert.equal(locale.meta.tag, tag);
    assert.ok(locale.meta.name);
    for (const [key, value] of Object.entries(en.messages)) {
      assert.ok(key in locale.messages, `${tag}: missing ${key}`);
      assert.ok(locale.messages[key].trim() !== '', `${tag}: empty ${key}`);
      assert.deepEqual(placeholders(locale.messages[key]), placeholders(value), `${tag}: placeholders of ${key}`);
    }
    for (const key of Object.keys(locale.messages)) assert.ok(key in en.messages, `${tag}: unknown key ${key}`);
  });
}
