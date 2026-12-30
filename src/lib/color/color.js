/**
 * PCL 5 color: palettes, Configure Image Data (CID), color component entries and the foreground
 * color (IG chapter 14).
 *
 * All colors are kept as sRGB byte triples [r, g, b]; device CMY is converted with c = 255 − r.
 * Device-independent spaces (colorimetric RGB, CIE L*a*b*, luminance-chrominance) are converted
 * to sRGB; neoPCL shows colors on screen and does not emulate printer calibration.
 */

/** Color space names by CID byte 0 (IG 14-15). */
export const COLOR_SPACES = Object.freeze({ 0: 'Device RGB', 1: 'Device CMY', 2: 'Colorimetric RGB', 3: 'CIE L*a*b*', 4: 'Luminance-Chrominance' });
/** Pixel encoding modes by CID byte 1. */
export const ENCODINGS = Object.freeze({ 0: 'Indexed by plane', 1: 'Indexed by pixel', 2: 'Direct by plane', 3: 'Direct by pixel' });

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const R = [255, 0, 0];
const G = [0, 255, 0];
const B = [0, 0, 255];
const Y = [255, 255, 0];
const M = [255, 0, 255];
const C = [0, 255, 255];

/**
 * Builds the default palette of a CID (IG 14-24, "Device RGB palettes" and "Device CMY and
 * device-independent palettes").
 * @param {number} space Color space (0–4).
 * @param {number} bitsPerIndex Bits per index (1–8).
 * @returns {number[][]} Colors.
 */
export function defaultCidPalette(space, bitsPerIndex) {
  const size = 1 << Math.max(1, Math.min(8, bitsPerIndex));
  let base;
  if (space === 0) {
    base = bitsPerIndex === 1 ? [WHITE, BLACK] : bitsPerIndex === 2 ? [BLACK, R, G, WHITE] : [BLACK, R, G, Y, B, M, C, WHITE];
  } else {
    base = bitsPerIndex === 1 ? [WHITE, BLACK] : bitsPerIndex === 2 ? [WHITE, C, M, BLACK] : [WHITE, C, M, B, Y, G, R, BLACK];
  }
  const out = [];
  for (let i = 0; i < size; i++) out.push((base[i] ?? BLACK).slice());
  return out;
}

/**
 * Decodes a Configure Image Data block (IG 14-15) into a palette description.
 * @param {Uint8Array} d CID data (6 bytes short form, 18 bytes long form for device spaces).
 * @returns {{palette: object|null, error: string|null}} New palette or error.
 */
export function decodeCid(d) {
  if (d.length < 6) return { palette: null, error: `CID too short (${d.length} bytes)` };
  const space = d[0];
  const encoding = d[1];
  const bitsPerIndex = d[2];
  if (!(space in COLOR_SPACES)) return { palette: null, error: `unknown CID color space ${space}` };
  if (!(encoding in ENCODINGS)) return { palette: null, error: `unknown CID pixel encoding ${encoding}` };
  const indexed = encoding === 0 || encoding === 1;
  // invalid configurations are ignored (IG 14-15, 14-16)
  if (indexed && (bitsPerIndex < 1 || bitsPerIndex > 8)) return { palette: null, error: `${bitsPerIndex} bits per index are not between 1 and 8` };
  if (encoding === 1 && ![1, 2, 4, 8].includes(bitsPerIndex)) return { palette: null, error: `${bitsPerIndex} bits per index are not possible with pixel encoding 1` };
  if (encoding === 2 && space > 1) return { palette: null, error: `pixel encoding 2 needs a device color space, not ${COLOR_SPACES[space]}` };
  // indexed data only takes the references from these bytes: at most 15 bits, 0 is the default;
  // direct data by plane has one plane, that is one bit, per primary (Color TRM 2-11, IG 14-16,
  // 14-18), and other numbers leave the command ignored (source: 'oracle')
  const bitsPerPrimary = [d[3], d[4], d[5]].map((b) => (indexed ? Math.min(b, 15) : encoding === 2 ? b || 1 : b));
  if (encoding === 2 && bitsPerPrimary.some((b) => b > 1)) return { palette: null, error: `pixel encoding 2 needs 1 bit per primary, not ${bitsPerPrimary.join(', ')}` };
  if (!indexed && bitsPerPrimary.some((b) => b > 16)) return { palette: null, error: `${bitsPerPrimary.join(', ')} bits per primary are too many` };
  const white = [];
  const black = [];
  // short form defaults (Color TRM 2-17): device RGB has white at the maximum value, device
  // CMY at 0 (no ink) and black at the maximum
  for (let i = 0; i < 3; i++) {
    const max = (1 << (bitsPerPrimary[i] || 8)) - 1;
    white.push(space === 1 ? 0 : max);
    black.push(space === 1 ? max : 0);
  }
  // long form (Color TRM 2-17, 2-18): six signed 16-bit references, the three white
  // references at bytes 6, 8, 10, then the three black references at bytes 12, 14, 16
  if (d.length >= 18 && (space === 0 || space === 1)) {
    const int16 = (o) => ((d[o] << 8) | d[o + 1]) << 16 >> 16;
    for (let i = 0; i < 3; i++) {
      white[i] = int16(6 + i * 2);
      black[i] = int16(12 + i * 2);
    }
  }
  // CIE L*a*b* data ranges (Color TRM 2-16, 2-18): pixel values 0 … 2^bits − 1 are scaled
  // linearly onto them; the long form gives minimum and maximum as IEEE floats
  let labRange = [[0, 100], [-100, 100], [-100, 100]];
  if (space === 3 && d.length >= 30) {
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    labRange = [0, 1, 2].map((i) => [dv.getFloat32(6 + i * 8, false), dv.getFloat32(10 + i * 8, false)]);
  }
  const palette = {
    labRange,
    mode: 0,
    space: ['RGB', 'CMY', 'RGB', 'Lab', 'YCC'][space],
    spaceCode: space,
    encoding,
    bitsPerIndex,
    bitsPerPrimary,
    white,
    black,
    // the palette has 2^bits entries in every encoding; direct data does not use it, but later
    // color commands do (Color TRM 2-11)
    colors: defaultCidPalette(space, indexed || (bitsPerIndex >= 1 && bitsPerIndex <= 8) ? bitsPerIndex : 1),
    simple: false,
  };
  return { palette, error: null };
}

/**
 * Converts three color components in the palette's color space to sRGB (IG 14-33 scaling
 * formula: (value − black) × 255 / (white − black)). The white and black references give the
 * direction, so device CMY (white 0, black at the maximum) needs no inversion.
 * @param {object} p Palette.
 * @param {number[]} v Components.
 * @returns {number[]} [r, g, b] 0–255.
 */
export function componentsToRGB(p, v) {
  if (p.space === 'Lab') return labToRGB(v[0], v[1], v[2]);
  if (p.space === 'YCC') {
    const y = v[0];
    const cb = v[1] - 128;
    const cr = v[2] - 128;
    return [clamp(y + 1.402 * cr), clamp(y - 0.344136 * cb - 0.714136 * cr), clamp(y + 1.772 * cb)];
  }
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const w = p.white?.[i] ?? 255;
    const k = p.black?.[i] ?? 0;
    const scaled = w === k ? 0 : ((v[i] - k) * 255) / (w - k);
    out[i] = clamp(scaled);
  }
  return out;
}

/**
 * Converts the components of a raster pixel to sRGB: CIE L*a*b* pixel values are scaled from
 * 0 … 2^bits − 1 onto the palette's data ranges first (Color TRM 2-16, 2-18); other spaces use
 * their white and black references (componentsToRGB).
 * @param {object} p Palette.
 * @param {number[]} v Pixel components.
 * @returns {number[]} [r, g, b] 0–255.
 */
export function pixelToRGB(p, v) {
  if (p.space !== 'Lab') return componentsToRGB(p, v);
  const range = p.labRange ?? [[0, 100], [-100, 100], [-100, 100]];
  const c = [0, 1, 2].map((i) => {
    const max = (1 << (p.bitsPerPrimary?.[i] || 8)) - 1;
    const [lo, hi] = range[i];
    // data outside the short form ranges is clipped to them (Color TRM 2-18)
    const short = i === 0 ? [0, 100] : [-100, 100];
    return Math.max(short[0], Math.min(short[1], lo + (v[i] / max) * (hi - lo)));
  });
  return labToRGB(c[0], c[1], c[2]);
}

/**
 * Converts CIE L*a*b* (D65) to sRGB.
 * @param {number} L Lightness 0–100.
 * @param {number} a a*.
 * @param {number} b b*.
 * @returns {number[]} [r, g, b].
 */
function labToRGB(L, a, b) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const f = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const X = 0.95047 * f(fx);
  const Yv = 1.0 * f(fy);
  const Z = 1.08883 * f(fz);
  const lin = [3.2406 * X - 1.5372 * Yv - 0.4986 * Z, -0.9689 * X + 1.8758 * Yv + 0.0415 * Z, 0.0557 * X - 0.204 * Yv + 1.057 * Z];
  return lin.map((c) => clamp(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
}

/**
 * Clamps and rounds a channel value.
 * @param {number} v Value.
 * @returns {number} Integer 0–255.
 */
function clamp(v) {
  return v <= 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * True for a palette in device RGB. Colorimetric RGB (color space 2) is device-independent and
 * has no black and white references that commands could set (Color TRM 2-6, 2-15).
 * @param {object} p Palette.
 * @returns {boolean} Result.
 */
function isDeviceRGB(p) {
  return p.space === 'RGB' && (p.spaceCode ?? 0) === 0;
}

/**
 * Converts the color of an HP-GL/2 pen (PC) to sRGB. Pen colors are red, green and blue in every
 * color space (Color TRM 7-16), in the range of CR (Color TRM 7-18). A device RGB palette has
 * that range as its black and white references; the references of device CMY run the other way,
 * from no ink (white) to full ink (black); the other spaces have a range for the pens only.
 * @param {object} p Palette.
 * @param {number[]} v Red, green and blue.
 * @returns {number[]} [r, g, b] 0–255.
 */
export function penToRGB(p, v) {
  let { black, white } = p;
  if (p.space === 'CMY') [black, white] = [white, black];
  else if (!isDeviceRGB(p)) ({ black, white } = p.penRange ?? { black: [0, 0, 0], white: [255, 255, 255] });
  return componentsToRGB({ space: 'RGB', black, white }, v);
}

/**
 * Sets the range of the pen colors (CR, Color TRM 7-18), which PCL shares as the references of
 * the palette (IG 17-15), see penToRGB().
 * @param {object} p Palette (changed).
 * @param {number[]} black Values of red, green and blue without any light.
 * @param {number[]} white Values of red, green and blue at full light.
 * @returns {void}
 */
export function setPenRange(p, black, white) {
  if (p.space === 'CMY') [p.white, p.black] = [black, white];
  else if (isDeviceRGB(p)) [p.black, p.white] = [black, white];
  else p.penRange = { black, white };
}

/**
 * Pen of an HP-GL/2 palette a pen number stands for: numbers beyond the palette wrap around the
 * pens other than 0 (Color TRM 7-17, SP).
 * @param {number} pen Pen number.
 * @param {number} n Pens of the palette.
 * @returns {number} Pen number below n.
 */
export function wrapPen(pen, n) {
  if (pen < n) return pen;
  return n <= 2 ? 1 : ((pen - 1) % (n - 1)) + 1;
}

/**
 * Color of a palette index. Indices beyond the palette wrap around; those of a palette made
 * under HP-GL/2 as its pens do (IG 14-41, Color TRM 3-18).
 * @param {object} p Palette.
 * @param {number} index Index.
 * @returns {number[]} [r, g, b].
 */
export function paletteColor(p, index) {
  const n = p.colors.length;
  const v = Math.trunc(index);
  if (v >= n && (p.hpgl || p.unlocked)) return p.colors[wrapPen(v, n)];
  return p.colors[((v % n) + n) % n];
}
