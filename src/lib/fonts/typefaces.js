/**
 * HP typeface numbers (IG 9-17, typeface family; PCL 5 Comparison Guide chapter 3, internal
 * typefaces, and Appendix C, typeface codes). A typeface number is the family number in the
 * low 12 bits plus a vendor value × 4096 (0 = HP, 1 = AGFA, 4 = Microsoft, 6 = Adobe, …).
 *
 * `cls` says which substitute fits the design: 'sans', 'serif' or 'mono' (fixed pitch).
 */

/** Full typeface number → [name, class]. */
const FULL = {
  0: ['Line Printer', 'mono'],
  3: ['Courier', 'mono'],
  48: ['Stick', 'mono'], // HP-GL/2 default font (TRM 23-7)
  4099: ['Courier', 'mono'],
  4101: ['CG Times', 'serif'],
  4102: ['Letter Gothic', 'mono'],
  4113: ['CG Omega', 'sans'],
  4116: ['Coronet', 'serif'],
  4119: ['CG Century Schoolbook', 'serif'],
  4140: ['Clarendon', 'serif'],
  4148: ['Univers', 'sans'],
  4168: ['Antique Olive', 'sans'],
  4197: ['Garamond Antiqua', 'serif'],
  4297: ['Marigold', 'serif'],
  4362: ['Albertus', 'sans'],
  16602: ['Arial', 'sans'],
  16686: ['Symbol', 'serif'],
  16901: ['Times New Roman', 'serif'],
  16900: ['Courier New', 'mono'],
  24580: ['Helvetica', 'sans'],
  24591: ['Palatino', 'serif'],
  24607: ['ITC Avant Garde Gothic', 'sans'],
  24623: ['ITC Bookman', 'serif'],
  24703: ['New Century Schoolbook', 'serif'],
  25093: ['Times', 'serif'],
  31402: ['Wingdings', 'sans'],
  45099: ['ITC Zapf Chancery', 'serif'],
  45101: ['ITC Zapf Dingbats', 'sans'],
};

/** Family number (low 12 bits) → [name, class] for numbers not in FULL. */
const FAMILY = {
  0: ['Line Printer', 'mono'],
  3: ['Courier', 'mono'],
  4: ['Helvetica', 'sans'],
  5: ['Times Roman', 'serif'],
  6: ['Letter Gothic', 'mono'],
  8: ['Prestige', 'mono'],
  11: ['Presentations', 'mono'],
  17: ['Optima', 'sans'],
  18: ['Garamond', 'serif'],
  20: ['Coronet', 'serif'],
  23: ['Century Schoolbook', 'serif'],
  44: ['Clarendon', 'serif'],
  52: ['Univers', 'sans'],
  72: ['Antique Olive', 'sans'],
  101: ['Garamond', 'serif'],
  201: ['Marigold', 'serif'],
  218: ['Arial', 'sans'],
  266: ['Albertus', 'sans'],
  517: ['Times New Roman', 'serif'],
};

/**
 * Describes a typeface number.
 * @param {number} n Typeface number.
 * @returns {{number: number, name: string|null, cls: 'sans'|'serif'|'mono'}} Name (null if
 *   unknown) and substitute class (unknown typefaces count as sans-serif).
 */
export function typefaceInfo(n) {
  const e = FULL[n] ?? FAMILY[n & 0xfff];
  return { number: n, name: e ? e[0] : null, cls: e ? e[1] : 'sans' };
}
