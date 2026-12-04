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
  smoothing: 'smooth', // 'smooth' or 'exact' device dots when enlarged (FR-020)
  showThumbnails: true,
  showDetails: true,
  encodings: {}, // font name -> code page chosen by the user (FR-072)
  logSeverities: ['error', 'warning', 'info'],
});

/**
 * Reads the stored preferences.
 * @returns {{language: string|null, theme: 'light'|'dark'|null, pageView: 'auto'|'simplex',
 *   smoothing: 'smooth'|'exact', showThumbnails: boolean, showDetails: boolean,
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
    smoothing: stored.smoothing === 'exact' ? 'exact' : 'smooth',
    showThumbnails: stored.showThumbnails !== false,
    showDetails: stored.showDetails !== false,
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
