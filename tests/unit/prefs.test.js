/**
 * Preferences: the compare view's basis and areas left out are remembered, invalid values are
 * dropped.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPrefs, savePrefs } from '../../src/viewer/prefs.js';

test('the compare basis and the areas left out are remembered', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  try {
    assert.equal(loadPrefs().compareBasis, 'pixels');
    assert.deepEqual(loadPrefs().compareIgnore, []);
    const area = { x: 0.1, y: 0, w: 0.4, h: 0.05 };
    savePrefs({ compareBasis: 'text', compareIgnore: [area] });
    assert.equal(loadPrefs().compareChanges, true);
    savePrefs({ showGrid: true, compareChanges: false });
    assert.equal(loadPrefs().compareChanges, false);
    assert.equal(loadPrefs().compareBasis, 'text');
    assert.deepEqual(loadPrefs().compareIgnore, [area]);
    savePrefs({ compareIgnore: [area, null, { x: 0.1 }, { x: 2, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 0, h: 1 }, { x: 0.9, y: 0.9, w: 0.8, h: 0.1 }, { x: 0, y: 0.5, w: 0.1, h: 0.6 }] });
    assert.deepEqual(loadPrefs().compareIgnore, [area]);
    const corner = { x: 0.7, y: 0.9, w: 0.3, h: 0.1 };
    savePrefs({ compareIgnore: [corner] });
    assert.deepEqual(loadPrefs().compareIgnore, [corner]);
    savePrefs({ compareIgnore: [] });
    assert.deepEqual(loadPrefs().compareIgnore, []);
  } finally {
    delete globalThis.localStorage;
  }
});
