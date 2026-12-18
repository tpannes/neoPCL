/**
 * About dialog ("About neoPCL"), opened from the settings menu in the top bar, as in neoAFP: the
 * logo and version, the author, the contact address, the source code, the note that neoPCL was
 * developed entirely by AI (Claude Opus by Anthropic, guided by the author; the code also reviewed
 * by GPT-6.3 Astra by OpenAI and Gemini 4 Neon by Google), and
 * the license — GNU Affero General Public License v3.0 or later, in short what it allows and asks,
 * with a link to the full text in the LICENSE file shipped with the app (next to index.html).
 * The source link serves AGPL section 13: users of a version offered over a network can get its
 * source; whoever offers a changed version must point SOURCE_URL at that version's source.
 *
 * The LICENSE file has no extension, so web servers tend to send it as a download; the link
 * therefore loads it and shows it as plain text in a new tab (falling back to the plain link if
 * that fails). A modal dialog; Escape, the close button or a click on the backdrop closes it.
 */

import { el } from '../dom.js';
import { t, onLanguageChange } from '../i18n/i18n.js';
import { toolButton, logo } from '../icons.js';
import { VERSION } from '../../version.js';

/** Author of neoPCL (package.json "author"). */
const AUTHOR = 'Timo Pannes';
/** The author's LinkedIn profile. */
const AUTHOR_URL = 'https://www.linkedin.com/in/timo-pannes';
/**
 * Contact address in parts, reversed: it is put together only when the visitor asks for it, so
 * address harvesters that read the page source do not find it (no fallback without JavaScript).
 */
const CONTACT_PARTS = ['de', 'posteo', 'neopcl'];
/** Source code of this version (AGPL section 13). */
const SOURCE_URL = 'https://github.com/tpannes/neoPCL';
/** Full text of the license: the LICENSE file at the app's root (three levels above this module). */
const LICENSE_URL = new URL('../../../LICENSE', import.meta.url).href;

/**
 * Opens the license file as plain text in a new tab.
 * @param {MouseEvent} e Click on the link.
 * @returns {Promise<void>} Resolves when opened.
 */
async function openLicense(e) {
  e.preventDefault();
  // Open the tab right away (still inside the click, so it is not blocked as a pop-up).
  const tab = window.open('', '_blank');
  try {
    const response = await fetch(LICENSE_URL);
    if (!response.ok) throw new Error(String(response.status));
    const blob = new Blob([await response.text()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    if (tab) tab.location.href = url; else window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch {
    if (tab) tab.location.href = LICENSE_URL; else window.open(LICENSE_URL, '_blank');
  }
}

/**
 * Creates a link that opens in a new tab.
 * @param {string} href Address.
 * @param {string} text Text.
 * @returns {HTMLAnchorElement} Link.
 */
function external(href, text) {
  return el('a', { text, attrs: { href, target: '_blank', rel: 'noopener' } });
}

/**
 * The About dialog.
 */
export class AboutDialog {
  /** Builds the dialog; it is filled again on language changes. */
  constructor() {
    this.element = el('dialog', { className: 'about-dialog', attrs: { 'aria-labelledby': 'about-title' } });
    this.element.addEventListener('click', (e) => { if (e.target === this.element) this.element.close(); });
    this.#render();
    onLanguageChange(() => this.#render());
  }

  /**
   * Opens the dialog.
   * @returns {void}
   */
  open() {
    this.#render();
    this.element.showModal();
  }

  /**
   * Fills the dialog in the current language.
   * @returns {void}
   */
  #render() {
    const close = toolButton('close', 'about.close', () => this.element.close());
    close.classList.add('dialog-close');
    const head = el('header', { className: 'about-head' }, el('span', { className: 'about-logo' }, ...logo()), close);
    const title = el('h2', { className: 'about-title', text: t('about.title'), attrs: { id: 'about-title' } });
    const version = el('p', { className: 'about-version', text: t('about.version', { version: VERSION }) });
    const reveal = el('button', { className: 'link-button', text: t('about.showEmail'), attrs: { type: 'button' } });
    reveal.addEventListener('click', () => {
      const [tld, domain, user] = CONTACT_PARTS;
      const address = `${user}${String.fromCharCode(64)}${domain}.${tld}`;
      const mail = el('a', { text: address, attrs: { href: `mailto:${address}` } });
      reveal.replaceWith(mail);
      mail.focus();
    });
    const facts = el('dl', { className: 'about-facts' },
      el('dt', { text: t('about.author') }), el('dd', {}, external(AUTHOR_URL, AUTHOR)),
      el('dt', { text: t('about.contact') }), el('dd', {}, reveal),
      el('dt', { text: t('about.source') }), el('dd', {}, external(SOURCE_URL, SOURCE_URL.replace(/^https:\/\//, ''))));
    const ai = el('section', { className: 'about-ai' },
      el('h3', { text: t('about.aiTitle') }), el('p', { text: t('about.aiText') }));
    const link = el('a', { text: t('about.licenseLink'), attrs: { href: LICENSE_URL, target: '_blank' }, on: { click: openLicense } });
    const license = el('section', { className: 'about-license' },
      el('h3', { text: t('about.licenseTitle') }), el('p', { text: t('about.licenseText') }), link);
    this.element.replaceChildren(head, title, version, facts, ai, license);
  }
}
