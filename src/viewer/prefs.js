/**
 * Viewer preferences stored on this device: interface language and view choices.
 * Print jobs themselves are never stored. Storage may be unavailable (private windows, blocked
 * site data), so every access is guarded and falls back to defaults.
 */

const KEY = 'neopcl.prefs';

/** Default preferences. */
export const DEFAULT_PREFS = Object.freeze({
  language: null, // null = follow the browser language
  theme: null, // 'light' or 'dark'; null = follow the system setting (theme.js)
  pageView: 'auto', // 'auto' = sheets as the job's duplex setting says, 'simplex' = one page after another
  showThumbnails: true,
  showDetails: true,
  showGrid: false, // millimetre grid over the pages
  hideTestPrint: false, // leave out the word "TEST" drawn as a test print
  thumbMode: 'pages', // thumbnails: 'pages' (one per page) or 'sheets' (front and back side by side)
  thumbWidth: 168, // width of the thumbnail panel in CSS pixels (dragged steplessly)
  encodings: {}, // font name -> code page chosen by the user (FR-072)
  logSeverities: ['error', 'warning', 'info'],
});

/**
 * Reads the stored preferences.
 * @returns {{language: string|null, theme: 'light'|'dark'|null, pageView: 'auto'|'simplex',
 *   showThumbnails: boolean, showDetails: boolean, showGrid: boolean, hideTestPrint: boolean, thumbMode: 'pages'|'sheets', thumbWidth: number,
 *   encodings: Record<string,string>, logSeverities: ('error'|'warning'|'info')[],
 *   hexCodePage: string}} Preferences,
 *   with defaults for anything missing or invalid.
 */
export function loadPrefs() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
  } catch {
    stored = {};
  }
  return {
    language: typeof stored.language === 'string' ? stored.language : DEFAULT_PREFS.language,
    theme: stored.theme === 'light' || stored.theme === 'dark' ? stored.theme : null,
    pageView: stored.pageView === 'simplex' ? 'simplex' : 'auto',
    showThumbnails: stored.showThumbnails !== false,
    showDetails: stored.showDetails !== false,
    showGrid: stored.showGrid === true,
    hideTestPrint: stored.hideTestPrint === true,
    thumbMode: stored.thumbMode === 'sheets' ? 'sheets' : 'pages',
    thumbWidth: Number.isFinite(stored.thumbWidth) ? stored.thumbWidth : DEFAULT_PREFS.thumbWidth,
    encodings: stored.encodings && typeof stored.encodings === 'object' ? { ...stored.encodings } : {},
    logSeverities: Array.isArray(stored.logSeverities)
      ? DEFAULT_PREFS.logSeverities.filter((s) => stored.logSeverities.includes(s))
      : [...DEFAULT_PREFS.logSeverities],
    hexCodePage: typeof stored.hexCodePage === 'string' ? stored.hexCodePage : 'latin1',
  };
}

/**
 * Changes one or more preferences and stores them.
 * @param {Partial<ReturnType<typeof loadPrefs>>} changes Values to change.
 * @returns {ReturnType<typeof loadPrefs>} The updated preferences.
 */
export function savePrefs(changes) {
  const next = { ...loadPrefs(), ...changes };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: the change applies to this session only.
  }
  return next;
}
