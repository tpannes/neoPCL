/**
 * <settings-menu>: the settings at the right end of the top bar, as in neoAFP. The menu button
 * (three lines) opens a panel with
 * - Language: every interface language by its own name with a small flag (local image files: flag
 *   emoji are not drawn on every system);
 * - Theme: system, light or dark (theme.js);
 * - Manual: opens the manual (manual/) in the language of the interface in a new tab;
 * - Release notes and About neoPCL: each opens its dialog and closes the panel.
 * Language and theme are radio buttons, so the arrow keys work as everywhere. A choice applies at
 * once and the panel stays open; Escape (focus back on the button), a click outside or the
 * button closes it.
 */

import { applyTranslations, availableLanguages, setLanguage, currentLanguage, onLanguageChange } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';
import { storedTheme, setTheme } from '../theme.js';

/** Flag file (in assets/flags/) per language tag; languages without an entry show no flag. */
const FLAGS = { en: 'gb', de: 'de', fr: 'fr', es: 'es', it: 'it', nl: 'nl', 'zh-Hans': 'cn', ja: 'jp' };
const FLAG_DIR = new URL('../assets/flags/', import.meta.url);

/** The manual; it exists in German and English, the other interface languages open the English one. */
const MANUAL_DIR = new URL('../../../manual/', import.meta.url);
const MANUAL_LANGUAGES = ['de', 'en'];

/** The themes (value, icon, text key); '' follows the system. */
const THEMES = [['', 'themeSystem', 'theme.system'], ['light', 'sun', 'theme.light'], ['dark', 'moon', 'theme.dark']];

/**
 * Creates the flag image of a language.
 * @param {string} tag Language tag.
 * @returns {HTMLImageElement|HTMLSpanElement} Image (decorative), or an empty placeholder.
 */
function flag(tag) {
  const node = document.createElement(FLAGS[tag] ? 'img' : 'span');
  node.className = 'flag';
  if (FLAGS[tag]) {
    node.src = new URL(`${FLAGS[tag]}.svg`, FLAG_DIR).href;
    node.alt = '';
    node.width = 20;
    node.height = 14;
  }
  return node;
}

/**
 * Creates one choice of a group of radio buttons.
 * @param {string} name Group name.
 * @param {string} value Value.
 * @param {boolean} checked Whether it is the current choice.
 * @param {...Node} content Flag or icon, and label.
 * @returns {HTMLLabelElement} The choice.
 */
function choice(name, value, checked, ...content) {
  const label = document.createElement('label');
  label.className = 'settings-choice';
  const input = document.createElement('input');
  input.type = 'radio';
  input.className = 'visually-hidden';
  input.name = name;
  input.value = value;
  input.checked = checked;
  label.append(input, ...content);
  return label;
}

export class SettingsMenu extends HTMLElement {
  /**
   * Builds the button and the panel.
   * @param {{about: {open: () => void}, releaseNotes: {open: () => void}}} app Application frame
   *   (holds the About dialog and the release notes).
   * @returns {Promise<void>} Resolves when the languages are listed.
   */
  async attach(app) {
    this.app = app;
    this.button = iconButton('settings', 'settings.menu', { className: 'settings-button' });
    // Narrow windows show only the icon, so the name is set here too.
    this.button.dataset.i18nAttr = 'title:settings.title,aria-label:settings.menu';
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.setAttribute('aria-controls', 'settings-panel');
    this.button.addEventListener('click', () => this.toggle());
    this.panel = document.createElement('div');
    this.panel.id = 'settings-panel';
    this.panel.className = 'settings-panel';
    this.panel.setAttribute('role', 'dialog');
    this.panel.dataset.i18nAttr = 'aria-label:settings.title';
    this.panel.hidden = true;
    this.languages = this.#group('toolbar.language', 'settings-languages');
    this.themes = this.#group('theme.title', 'settings-themes');
    for (const [value, iconName, key] of THEMES) {
      const text = document.createElement('span');
      text.dataset.i18n = key;
      this.themes.append(choice('theme', value, (storedTheme() ?? '') === value, icon(iconName), text));
    }
    this.themes.addEventListener('change', (e) => setTheme(e.target.value || null));
    this.languages.addEventListener('change', (e) => setLanguage(e.target.value));
    this.panel.append(this.languages.parentElement, this.themes.parentElement, this.#dialogSection());
    this.append(this.button, this.panel);
    // On the document and before all others: the focus may have left the open panel (a click on a
    // title, Tab past the last item).
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || this.panel.hidden) return;
      // Only the panel closes: Escape also ends other modes (tracing on the page).
      e.stopPropagation();
      this.toggle(false);
      this.button.focus();
    }, true);
    document.addEventListener('pointerdown', (e) => {
      if (!this.contains(e.target) && !e.target.closest?.('dialog')) this.toggle(false);
    });
    const current = currentLanguage();
    this.languages.append(...(await availableLanguages()).map(({ tag, name }) => {
      const text = document.createElement('span');
      text.lang = tag;
      text.textContent = name;
      return choice('language', tag, tag === current, flag(tag), text);
    }));
    applyTranslations(this);
  }

  /**
   * Builds the section with the manual and the items that open a dialog.
   * @returns {HTMLElement} Section.
   */
  #dialogSection() {
    const section = document.createElement('section');
    section.className = 'settings-links';
    section.append(this.#manualLink());
    for (const [iconName, key, dialog] of [['sparkle', 'releaseNotes.title', this.app.releaseNotes], ['info', 'about.open', this.app.about]]) {
      const item = iconButton(iconName, key, { className: 'settings-link' });
      item.setAttribute('aria-haspopup', 'dialog');
      item.addEventListener('click', () => {
        // The focus goes back to the settings button when the dialog closes.
        this.toggle(false);
        this.button.focus();
        dialog.open();
      });
      section.append(item);
    }
    return section;
  }

  /**
   * Builds the link to the manual; it follows the language of the interface.
   * @returns {HTMLAnchorElement} Link.
   */
  #manualLink() {
    const link = document.createElement('a');
    link.className = 'settings-link with-icon';
    link.target = '_blank';
    link.rel = 'noopener';
    const label = document.createElement('span');
    label.dataset.i18n = 'manual.open';
    link.append(icon('book'), label);
    link.addEventListener('click', () => this.toggle(false));
    const follow = () => {
      const language = currentLanguage();
      link.href = new URL(`${MANUAL_LANGUAGES.includes(language) ? language : 'en'}.html`, MANUAL_DIR).href;
    };
    follow();
    onLanguageChange(follow);
    return link;
  }

  /**
   * Builds a section with a title and a group of choices.
   * @param {string} key Text key of the title.
   * @param {string} className Class of the group.
   * @returns {HTMLElement} The group (its parent is the section).
   */
  #group(key, className) {
    const section = document.createElement('section');
    const title = document.createElement('h2');
    title.className = 'settings-title';
    title.id = `${className}-title`;
    title.dataset.i18n = key;
    const group = document.createElement('div');
    group.className = className;
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-labelledby', title.id);
    section.append(title, group);
    return group;
  }

  /**
   * Opens or closes the panel.
   * @param {boolean} [open] True to open; toggles when omitted.
   * @returns {void}
   */
  toggle(open = this.panel.hidden) {
    if (open === !this.panel.hidden) return;
    this.panel.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
    if (open) this.panel.querySelector('button:not(:disabled), input:checked')?.focus();
  }
}

customElements.define('settings-menu', SettingsMenu);
