/**
 * Release notes: every major version, newest first, and a title and sentence for every item in
 * every language.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { releaseHistory } from '../../src/viewer/whats-new.js';

const LANGS = ['de', 'en', 'es', 'fr', 'it', 'ja', 'nl', 'zh-Hans'];

test('the release notes list the major versions newest first', () => {
  const history = releaseHistory();
  assert.deepEqual(history.map((h) => h.version), ['2.0', '1.0']);
  assert.ok(history.every((h) => h.items.length > 0));
});

test('every release note has a title and a sentence in every language', async () => {
  for (const lang of LANGS) {
    const { messages } = JSON.parse(await readFile(new URL(`../../src/viewer/locales/${lang}.json`, import.meta.url), 'utf8'));
    for (const { major, items } of releaseHistory()) {
      for (const item of items) {
        assert.ok(messages[`whatsNew.${major}.${item}`], `${lang}: whatsNew.${major}.${item}`);
        assert.ok(messages[`whatsNew.${major}.${item}.text`], `${lang}: whatsNew.${major}.${item}.text`);
      }
    }
  }
});
