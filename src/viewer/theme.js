/**
 * Light and dark theme: by default neoPCL follows the system setting
 * (`prefers-color-scheme`); the theme button in the top bar cycles through system, light and
 * dark. The choice is the `theme` preference (prefs.js), kept across browser sessions; "system"
 * is stored as no value, and then the system setting applies, also when it changes while neoPCL
 * is open.
 *
 * An explicit choice is set as `data-theme="light"|"dark"` on <html> (theme-init.js does this
 * before the page is drawn); base.css switches its colors on it, and on the system setting when
 * the attribute is missing.
 */

import { loadPrefs, savePrefs } from './prefs.js';

const system = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set();

/**
 * The theme chosen with the theme button.
 * @returns {'light'|'dark'|null} The stored choice, or null to follow the system.
 */
export function storedTheme() {
  return loadPrefs().theme;
}

/**
 * The theme in effect: the stored choice, else the system setting.
 * @returns {'light'|'dark'} Theme.
 */
export function currentTheme() {
  return storedTheme() ?? (system.matches ? 'dark' : 'light');
}

/**
 * Sets the theme and remembers it.
 * @param {'light'|'dark'|null} theme Theme, or null to follow the system again.
 * @returns {void}
 */
export function setTheme(theme) {
  savePrefs({ theme });
  apply();
}

/** Order of the theme button's states. */
const CYCLE = [null, 'light', 'dark'];

/**
 * The choice after the current one: system → light → dark → system.
 * @param {'light'|'dark'|null} [theme] Current choice (default: the stored one).
 * @returns {'light'|'dark'|null} Next choice.
 */
export function nextTheme(theme = storedTheme()) {
  return CYCLE[(CYCLE.indexOf(theme) + 1) % CYCLE.length];
}

/**
 * Calls a function whenever the theme in effect may have changed.
 * @param {(theme: 'light'|'dark') => void} fn Listener.
 * @returns {() => void} Removes the listener.
 */
export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Sets the attribute on <html> and tells the listeners. */
function apply() {
  const theme = storedTheme();
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  for (const fn of listeners) fn(currentTheme());
}

system.addEventListener('change', () => { if (!storedTheme()) apply(); });
apply();
