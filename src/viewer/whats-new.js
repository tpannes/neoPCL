/**
 * Release notes of the major versions, as in neoAFP: the settings menu lists every major version,
 * newest first, with its main features (components/release-notes.js). Version 1 lists the main
 * features neoPCL started with.
 *
 * Each major version lists its items; an item's title and sentence are the locale keys
 * `whatsNew.<major>.<item>` and `whatsNew.<major>.<item>.text`.
 */

/** Notes by major version, e.g. { 2: ['…', '…'] }. */
export const RELEASE_NOTES = {
  2: ['compare', 'compareOverlay', 'compareText', 'compareMatch', 'measure', 'settingsMenu', 'manual'],
};

/** The main features of version 1. */
const VERSION_1 = ['openFiles', 'printView', 'inspect', 'fonts', 'search', 'sheets', 'grid', 'export', 'testPrint'];

/**
 * The notes of every major version, newest first.
 * @returns {{version: string, major: string, items: string[]}[]} Notes (version as "2.0").
 */
export function releaseHistory() {
  return Object.entries({ 1: VERSION_1, ...RELEASE_NOTES })
    .sort(([a], [b]) => b - a)
    .map(([major, items]) => ({ version: `${major}.0`, major, items }));
}

