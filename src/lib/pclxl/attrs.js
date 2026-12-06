/**
 * Helpers for the attribute lists the PCL XL scanner returns: lookup by name, strings from
 * byte or uint16 arrays, and checks against the registry (required and accepted attributes,
 * XL20 §2.5 and the attribute list of each operator).
 */

import { ATTR, OPERATORS, attributeDef } from './registry.js';

/**
 * Maps an attribute list to an object by attribute name (the last value wins if repeated).
 * @param {import('./scanner.js').XlAttribute[]} attrs Attributes.
 * @param {number} [opTag] Operator tag (names attribute 173 per operator).
 * @returns {Record<string, *>} Values by name; unknown IDs as `attr<id>`.
 */
export function byName(attrs, opTag) {
  const out = {};
  for (const a of attrs) out[attributeDef(a.id, opTag)?.name ?? `attr${a.id}`] = a.value;
  return out;
}

/**
 * Text of a ubyte or uint16 array value (font and stream names, media names, comments).
 * @param {*} v Value.
 * @returns {string} Text ('' if not an array).
 */
export function str(v) {
  if (!v || typeof v === 'number') return '';
  let s = '';
  for (const c of v) s += String.fromCharCode(c);
  return s;
}

/**
 * A number from a scalar or the first element of an array value.
 * @param {*} v Value.
 * @param {number} [dflt] Default.
 * @returns {number} Number.
 */
export function num(v, dflt = 0) {
  if (typeof v === 'number') return v;
  if (v && v.length) return v[0];
  return dflt;
}

/**
 * Checks an operator's attribute list against the registry.
 * @param {number} tag Operator tag.
 * @param {import('./scanner.js').XlAttribute[]} attrs Attributes.
 * @returns {{unknown: number[], illegal: string[], missing: string[]}} Unknown attribute IDs,
 *   attributes the operator does not accept (App. K IllegalAttribute) and missing required ones
 *   (App. K MissingAttribute).
 */
export function checkAttributes(tag, attrs) {
  const op = OPERATORS.get(tag);
  const out = { unknown: [], illegal: [], missing: [] };
  const seen = new Set();
  for (const a of attrs) {
    const def = attributeDef(a.id, tag);
    if (!def) {
      out.unknown.push(a.id);
      continue;
    }
    seen.add(def.name);
    if (op && !op.required.includes(def.name) && !op.optional.includes(def.name)) out.illegal.push(def.name);
  }
  if (op) for (const name of op.required) if (!seen.has(name)) out.missing.push(name);
  return out;
}

/** Attribute IDs by name (re-exported for interpreters). */
export { ATTR };
