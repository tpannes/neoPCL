/**
 * Interface icons: small line drawings on a 24 × 24 grid, drawn with the current text color,
 * the same drawings as in neoAFP (icons.js there), and the borderless icon buttons that use them.
 */

import { el } from './dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Line icons on a 24 × 24 grid, same drawings as in neoAFP (icons.js there). */
export const ICONS = {
  // crosshair in a circle: pick an element on the page
  inspect: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  // arrow down onto a line: export (download)
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  // top bar: open files, the views Pages and Commands, the fonts dialog
  open: '<path d="M14 3v5h5"/><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M12 11v6M9 14l3-3 3 3"/>',
  pages: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M4 6v15h12" opacity=".5"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 10v10"/>',
  font: '<path d="M5 20L11 4h2l6 16M8 14h8"/>',
  // search: magnifier in the box, previous and next hit
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  // page navigation
  first: '<path d="M6 5v14M18 6l-7 6 7 6z"/>',
  previous: '<path d="M15 6l-6 6 6 6"/>',
  next: '<path d="M9 6l6 6-6 6"/>',
  last: '<path d="M18 5v14M6 6l7 6-7 6z"/>',
  // zoom: whole page, page width, 1:1, out, in
  fitPage: '<rect x="6" y="3" width="12" height="18" rx="1"/><path d="M12 7v10M9.5 9.5L12 7l2.5 2.5M9.5 14.5L12 17l2.5-2.5"/>',
  fitWidth: '<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M7 12h10M9.5 9.5L7 12l2.5 2.5M14.5 9.5L17 12l-2.5 2.5"/>',
  actualSize: '<path d="M4.5 9L7 7v10M15.5 9L18 7v10M11.5 10v.5M11.5 13.5v.5"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4M8 11h6"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4M8 11h6M11 8v6"/>',
  // page layout: one page (simplex), two sides of a sheet (duplex)
  page: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  sheetSides: '<rect x="2.5" y="5" width="8.5" height="14" rx="1"/><rect x="13" y="5" width="8.5" height="14" rx="1"/><path d="M5 9h4M5 12h4M15.5 9h4M15.5 12h4"/>',
  // compare view: two pages with a line between them, swap the sides, pages laid over each
  // other, previous and next difference (an arrow to a dot)
  compare: '<rect x="3" y="4" width="7" height="16" rx="1"/><rect x="14" y="4" width="7" height="16" rx="1"/><path d="M12 2v20"/>',
  swap: '<path d="M5 8h14M16 5l3 3-3 3M19 16H5M8 13l-3 3 3 3"/>',
  overlay: '<rect x="3" y="3" width="12" height="15" rx="1"/><rect x="9" y="6" width="12" height="15" rx="1"/>',
  // compare by the words of the pages
  textCompare: '<path d="M4 6h10M9 6v12M16 11h4M16 15h4M16 19h4"/>',
  // an area left out of the comparison: a dashed frame, crossed out
  ignoreArea: '<path d="M4 4h3M10 4h4M17 4h3v3M20 10v4M20 17v3h-3M14 20h-4M7 20H4v-3M4 14v-4M4 7V4M7 7l10 10"/>',
  diffUp: '<path d="M12 21V9M7 14l5-5 5 5"/><circle cx="12" cy="4" r="1.6"/>',
  diffDown: '<path d="M12 3v12M7 10l5 5 5-5"/><circle cx="12" cy="20" r="1.6"/>',
  // millimetre grid (graph paper) over the pages
  testPrint: '<circle cx="12" cy="5.5" r="2.5"/><path d="M10.5 8v4M13.5 8v4"/><rect x="4" y="12" width="16" height="4.5" rx="1"/><path d="M5.5 20h13M3 3l18 18"/>',
  grid: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>',
  // measuring: a ruler; remove all measurements: a bin
  measure: '<path d="M3 15.5L15.5 3 21 8.5 8.5 21z"/><path d="M6.5 12l2 2M9.5 9l3 3M12.5 6l2 2"/>',
  measureClear: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5.5M14 11v5.5"/>',
  // a tick in a circle: a feature on the start page
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/><path d="M12 14.5v2.5"/>',
  details: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  book: '<path d="M12 6.5C10 5 7 4.5 3 4.5v14c4 0 7 .5 9 2 2-1.5 5-2 9-2v-14c-4 0-7 .5-9 2z"/><path d="M12 6.5v14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r=".6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.6 2.6L16 9.5"/>',
  // settings menu (as in neoAFP): the menu button (three lines), the themes system, light and
  // dark, and the sparkle of the release notes
  settings: '<path d="M4 6.5h16M4 12h16M4 17.5h16"/>',
  themeSystem: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  sparkle: '<path d="M10 3l1.6 4.9L16.5 9.5l-4.9 1.6L10 16l-1.6-4.9L3.5 9.5l4.9-1.6z"/><path d="M18 14l.8 2.2 2.2.8-2.2.8L18 20l-.8-2.2-2.2-.8 2.2-.8z"/>',
  // hide a side panel (to the left or right)
  collapseLeft: '<path d="M12 6l-6 6 6 6M18 6l-6 6 6 6"/>',
  collapseRight: '<path d="M12 6l6 6-6 6M6 6l6 6-6 6"/>',
};

/**
 * Creates a line icon drawn with the text color.
 * @param {keyof ICONS} name Icon name.
 * @param {string} [className] More classes.
 * @returns {SVGSVGElement} Icon (decorative; the button's tooltip names it).
 */
export function icon(name, className = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `ico ${className}`.trim());
  svg.innerHTML = ICONS[name];
  return svg;
}

/**
 * Creates a borderless icon button (as in neoAFP); the label is its tooltip and accessible name.
 * @param {keyof ICONS} name Icon name.
 * @param {string} titleKey Locale key of the label.
 * @param {() => void} onClick Click handler.
 * @returns {HTMLButtonElement} Button.
 */
export function toolButton(name, titleKey, onClick) {
  const b = el('button', { className: 'tool', title: titleKey, attrs: { type: 'button' }, on: { click: onClick } });
  b.append(icon(name));
  return b;
}

/**
 * Builds the rail left at an edge by a hidden side panel; the whole rail is the button.
 * @param {'left'|'right'} side Edge.
 * @param {string} key Locale key of the label.
 * @param {() => void} onClick Action.
 * @returns {HTMLButtonElement} Rail.
 */
export function panelRail(side, key, onClick) {
  const b = toolButton(side === 'left' ? 'next' : 'previous', key, onClick);
  b.className = `panel-rail ${side}`;
  b.querySelector('.ico').classList.add('panel-grip');
  // the grip pulses once after the panel was hidden, to show where it went
  b.addEventListener('animationend', () => b.classList.remove('pulse'));
  return b;
}

/**
 * Creates a button with an icon and a translated label; the label is shown as text unless
 * `iconOnly` is set (then it is the tooltip and accessible name).
 * @param {string} iconName Icon name.
 * @param {string} labelKey Locale key of the label.
 * @param {{iconOnly?: boolean, className?: string}} [options] Options.
 * @returns {HTMLButtonElement} Button (labels are kept up to date by applyTranslations).
 */
export function iconButton(iconName, labelKey, { iconOnly = false, className = '' } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `${iconOnly ? 'icon-only' : 'with-icon'} ${className}`.trim();
  b.append(icon(iconName));
  if (iconOnly) {
    b.dataset.i18nAttr = `title:${labelKey},aria-label:${labelKey}`;
  } else {
    const span = document.createElement('span');
    span.dataset.i18n = labelKey;
    b.append(span);
  }
  return b;
}

/**
 * The written-out neoPCL logo: one image per theme; CSS shows the one that fits the theme in effect.
 * @returns {HTMLImageElement[]} Light and dark logo.
 */
export function logo() {
  return [
    el('img', { className: 'logo-light', attrs: { src: 'src/viewer/assets/logos/neopcl-logo.svg', alt: 'neoPCL' } }),
    el('img', { className: 'logo-dark', attrs: { src: 'src/viewer/assets/logos/neopcl-logo-dark.svg', alt: 'neoPCL' } }),
  ];
}
