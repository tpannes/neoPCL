/**
 * Configure Raster Data (IG 15, `Esc*g#W`), format 2 "complex direct planar": direct monochrome,
 * CMY or KCMY raster with a resolution and a number of intensity levels per component, as HP
 * inkjet drivers (PCL3GUI, e.g. CUPS rastertopclx) send it.
 *
 * A strip covers one row of the component with the lowest vertical resolution; a component with
 * a higher vertical resolution sends several rows per strip. Each row of a component is sent as
 * ceil(log2(levels)) planes, the least significant plane first; components follow each other in
 * the order of the command, and the last plane of a strip is sent with `Esc*b#W`.
 */

/**
 * Component names per number of components. IG 15-4 lists the four-component order as CMYK in
 * the text but sends black first in all its examples (15-6, 15-7), as HP drivers and CUPS
 * rastertopclx do; the examples are followed. Six and seven components are the photo inks of
 * CUPS rastertopclx (light cyan c, light magenta m, light black k, in its plane order).
 */
const NAMES = { 1: ['K'], 3: ['C', 'M', 'Y'], 4: ['K', 'C', 'M', 'Y'], 6: ['K', 'C', 'c', 'M', 'm', 'Y'], 7: ['K', 'C', 'c', 'M', 'm', 'Y', 'k'] };

/** Share of a light ink in the full ink of its color (an approximation for the view). */
const LIGHT_INK = 1 / 3;

/**
 * Decodes a Configure Raster Data block.
 * @param {Uint8Array} d Data bytes.
 * @returns {{crd?: object, rgb?: {h: number, v: number, compression: number}, error?: string,
 *   format?: number}} The configuration (format 2), the RGB raster of format 6, or an error;
 *   `format` names a format that is valid but not supported.
 */
export function decodeCrd(d) {
  if (d.length < 2) return { error: 'too short' };
  const format = d[0];
  if (format === 6) return decodeFormat6(d);
  if (format !== 2) return { format };
  const n = d[1];
  if (!NAMES[n]) return { error: `${n} components` };
  if (d.length < 2 + 6 * n) return { error: 'too short' };
  const comps = [];
  for (let i = 0; i < n; i++) {
    const o = 2 + 6 * i;
    const h = (d[o] << 8) | d[o + 1];
    const v = (d[o + 2] << 8) | d[o + 3];
    const levels = (d[o + 4] << 8) | d[o + 5];
    if (h < 1 || v < 1) return { error: 'resolution 0' };
    if (levels < 2 || levels > 255) return { error: `${levels} levels` };
    comps.push({ name: NAMES[n][i], h, v, levels, planes: Math.ceil(Math.log2(levels)) });
  }
  const crd = layout(comps);
  return crd ? { crd } : { error: 'resolutions are not multiples of each other' };
}

/**
 * Format 6, the 24-bit RGB configuration of HP inkjet drivers as CUPS rastertopclx writes it
 * (12 bytes): format, pen mode, number of components (1 = RGB, 16 bits), horizontal and vertical
 * resolution (16 bits each), compression method (3 or 10, also used without `Esc*b#M`),
 * orientation, bits per pixel (32) and planes per pixel (1 = pixel by pixel).
 * @param {Uint8Array} d Data bytes.
 * @returns {{rgb?: {h: number, v: number, compression: number}, error?: string, format?: number}}
 *   The RGB raster, or an error; another layout is reported as a format that is not supported.
 */
function decodeFormat6(d) {
  if (d.length < 12) return { error: 'too short' };
  const components = (d[2] << 8) | d[3];
  const h = (d[4] << 8) | d[5];
  const v = (d[6] << 8) | d[7];
  if (components !== 1 || d[11] !== 1) return { format: 6 };
  if (h < 1 || v < 1) return { error: 'resolution 0' };
  return { rgb: { h, v, compression: d[8] } };
}

/**
 * Completes a configuration: lowest and highest resolutions (higher ones must be multiples of
 * lower ones, IG 15-3), rows per strip and the plane slots of a strip in sending order.
 * @param {object[]} comps Components {name, h, v, levels, planes}.
 * @returns {object|null} Configuration, or null if the resolutions are not multiples.
 */
function layout(comps) {
  const minH = Math.min(...comps.map((c) => c.h));
  const maxH = Math.max(...comps.map((c) => c.h));
  const minV = Math.min(...comps.map((c) => c.v));
  const maxV = Math.max(...comps.map((c) => c.v));
  if (comps.some((c) => c.h % minH || maxH % c.h || c.v % minV || maxV % c.v)) return null;
  const slots = [];
  for (const [ci, c] of comps.entries()) {
    c.rows = c.v / minV;
    for (let row = 0; row < c.rows; row++) for (let bit = 0; bit < c.planes; bit++) slots.push({ comp: ci, row, bit });
  }
  return { format: 2, comps, minH, maxH, minV, maxV, slots };
}

/**
 * The configuration after Raster Resolution (`Esc*t#R`) following a CRD (IG 15-2): every
 * component at the new resolution with two levels; the number of components stays.
 * @param {object} crd Configuration.
 * @param {number} res Resolution.
 * @returns {object} New configuration.
 */
export function crdAtResolution(crd, res) {
  return layout(crd.comps.map((c) => ({ name: c.name, h: res, v: res, levels: 2, planes: 1 })));
}

/**
 * Converts one strip of plane rows into RGB rows at the highest resolution of the configuration.
 * @param {object} crd Configuration.
 * @param {Uint8Array[]} seeds Decoded plane rows in slot order.
 * @param {number} width Output width in pixels at the highest horizontal resolution.
 * @returns {Uint8Array[]} RGB rows (3 bytes per pixel), maxV / minV of them.
 */
export function crdStripRows(crd, seeds, width) {
  const out = [];
  const n = crd.maxV / crd.minV;
  const base = [];
  let s = 0;
  for (const c of crd.comps) {
    base.push(s);
    s += c.rows * c.planes;
  }
  const ink = { K: 0, C: 0, M: 0, Y: 0, c: 0, m: 0, k: 0 };
  for (let j = 0; j < n; j++) {
    const row = new Uint8Array(width * 3);
    for (let x = 0; x < width; x++) {
      ink.K = 0; ink.C = 0; ink.M = 0; ink.Y = 0; ink.c = 0; ink.m = 0; ink.k = 0;
      for (const [ci, c] of crd.comps.entries()) {
        const cr = Math.floor((j * c.v) / crd.maxV);
        const cx = Math.floor((x * c.h) / crd.maxH);
        let level = 0;
        for (let b = 0; b < c.planes; b++) {
          const sd = seeds[base[ci] + cr * c.planes + b];
          if (sd && (sd[cx >> 3] & (0x80 >> (cx & 7)))) level |= 1 << b;
        }
        ink[c.name] = Math.min(1, level / (c.levels - 1));
      }
      // light inks add a share of their full ink
      const k = 1 - Math.min(1, ink.K + LIGHT_INK * ink.k);
      row[x * 3] = Math.round(255 * (1 - Math.min(1, ink.C + LIGHT_INK * ink.c)) * k);
      row[x * 3 + 1] = Math.round(255 * (1 - Math.min(1, ink.M + LIGHT_INK * ink.m)) * k);
      row[x * 3 + 2] = Math.round(255 * (1 - ink.Y) * k);
    }
    out.push(row);
  }
  return out;
}

/**
 * Bytes of one plane row of a component.
 * @param {object} crd Configuration.
 * @param {number} comp Component index.
 * @param {number} width Source raster width in pixels of the lowest horizontal resolution.
 * @returns {number} Bytes.
 */
export function crdPlaneBytes(crd, comp, width) {
  return Math.ceil((width * crd.comps[comp].h) / crd.minH / 8);
}
