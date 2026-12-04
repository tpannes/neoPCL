/**
 * Small DOM helpers shared by the viewer's components.
 */

import { t } from './i18n/i18n.js';

/**
 * Creates an element.
 * @param {string} tag Tag name.
 * @param {{className?: string, text?: string, i18n?: string, params?: object, title?: string,
 *   attrs?: Record<string,string>, on?: Record<string, Function>}} [o] Options: `i18n` is a
 *   text key (kept up to date on language changes), `title` a text key for the tooltip.
 * @param {...(Node|string|null|undefined)} children Child nodes.
 * @returns {HTMLElement} The element.
 */
export function el(tag, o = {}, ...children) {
  const node = document.createElement(tag);
  if (o.className) node.className = o.className;
  if (o.text !== undefined) node.textContent = o.text;
  if (o.i18n) {
    node.dataset.i18n = o.i18n;
    if (o.params) node.dataset.i18nParams = JSON.stringify(o.params);
    node.textContent = t(o.i18n, o.params);
  }
  if (o.title) {
    node.dataset.i18nAttr = `title:${o.title},aria-label:${o.title}`;
    node.title = t(o.title);
    node.setAttribute('aria-label', t(o.title));
  }
  for (const [k, v] of Object.entries(o.attrs ?? {})) {
    // inline style attributes are blocked by the page's CSP; the CSSOM is allowed
    if (k === 'style') node.style.cssText = v;
    else node.setAttribute(k, v);
  }
  for (const [k, f] of Object.entries(o.on ?? {})) node.addEventListener(k, f);
  for (const c of children) if (c !== null && c !== undefined) node.append(c);
  return node;
}

/**
 * Formats a byte count for people.
 * @param {number} n Bytes.
 * @returns {string} E.g. "43.6 MB".
 */
export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Formats a byte offset as hexadecimal.
 * @param {number} n Offset.
 * @returns {string} E.g. "0x0001A2F0".
 */
export function hex(n) {
  return `0x${n.toString(16).toUpperCase().padStart(8, '0')}`;
}
