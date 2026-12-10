/**
 * Text parsing methods (IG 5-17, 5-18, `Esc&t#P`): how the bytes of text form character codes.
 * Methods 0 and 1 read one byte per character; 2 reads two bytes per character and control code
 * (an escape sequence is sent as 0x00 0x1B); 21, 31 and 38 read one or two bytes depending on the
 * first byte; 83 and 1008 read UTF-8 (later printers, as written by PCLParaphernalia).
 */

/** The methods a printer accepts; other values select method 0 (IG 5-17). */
const METHODS = new Set([0, 1, 2, 21, 31, 38, 83, 1008]);

/**
 * The method selected by a value of `Esc&t#P`.
 * @param {number} v Value.
 * @returns {number} Method (0 for values out of range).
 */
export function parsingMethod(v) {
  return METHODS.has(v) ? v : 0;
}

/**
 * Whether a method reads characters of more than one byte.
 * @param {number} m Method.
 * @returns {boolean} True for 2, 21, 31, 38, 83 and 1008.
 */
export function isMultiByte(m) {
  return m > 1;
}

/**
 * Number of bytes of the character that starts with a byte (method 2: always 2).
 * @param {number} b First byte.
 * @param {number} m Method.
 * @returns {number} 1 to 4.
 */
export function charLength(b, m) {
  switch (m) {
    case 2: return 2;
    case 21: return b >= 0x21 ? 2 : 1;
    case 31: return (b >= 0x81 && b <= 0x9f) || (b >= 0xe0 && b <= 0xfc) ? 2 : 1;
    case 38: return b >= 0x80 ? 2 : 1;
    case 83:
    case 1008:
      if (b >= 0xc2 && b <= 0xdf) return 2;
      if (b >= 0xe0 && b <= 0xef) return 3;
      if (b >= 0xf0 && b <= 0xf4) return 4;
      return 1;
    default: return 1;
  }
}

/**
 * Number of bytes a character takes at a position: as charLength, but a UTF-8 sequence ends
 * before the first byte that is no continuation byte (0x80–0xBF), which starts the next
 * character or command. A sequence cut by `end` keeps its full length (more bytes may follow).
 * @param {Uint8Array} bytes Buffer.
 * @param {number} i First byte.
 * @param {number} end End of the bytes available.
 * @param {number} m Method.
 * @returns {number} Bytes of the character.
 */
export function charSpan(bytes, i, end, m) {
  const len = charLength(bytes[i], m);
  if (m !== 83 && m !== 1008) return len;
  for (let k = 1; k < len; k++) {
    if (i + k >= end) return len;
    if ((bytes[i + k] & 0xc0) !== 0x80) return k;
  }
  return len;
}

/**
 * Character code of the bytes of one character: the bytes as a big-endian number, or for UTF-8
 * the code point (0xFFFD for a malformed sequence).
 * @param {Uint8Array} bytes Buffer.
 * @param {number} i First byte.
 * @param {number} len Bytes of the character.
 * @param {number} m Method.
 * @returns {number} Character code.
 */
export function charCode(bytes, i, len, m) {
  if (len === 1) return m === 83 || m === 1008 ? (bytes[i] < 0x80 ? bytes[i] : 0xfffd) : bytes[i];
  if (m !== 83 && m !== 1008) return (bytes[i] << 8) | bytes[i + 1];
  let cp = bytes[i] & (0xff >> (len + 1));
  for (let k = 1; k < len; k++) {
    const c = bytes[i + k];
    if ((c & 0xc0) !== 0x80) return 0xfffd;
    cp = (cp << 6) | (c & 0x3f);
  }
  const min = len === 2 ? 0x80 : len === 3 ? 0x800 : 0x10000;
  return cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? 0xfffd : cp;
}

/**
 * Splits text bytes into characters. A character cut off by the end of the bytes is dropped
 * (IG 5-18), as is a malformed UTF-8 sequence (the byte that ends it starts the next character).
 * @param {Uint8Array} bytes Buffer.
 * @param {number} start First byte.
 * @param {number} length Number of bytes.
 * @param {number} m Method.
 * @returns {{codes: number[], at: number[]}} Codes and the index of the first byte of each.
 */
export function decodeText(bytes, start, length, m) {
  const codes = [];
  const at = [];
  const end = start + length;
  for (let i = start; i < end;) {
    const len = charSpan(bytes, i, end, m);
    if (i + len > end) break;
    if (len === charLength(bytes[i], m)) {
      codes.push(charCode(bytes, i, len, m));
      at.push(i - start);
    }
    i += len;
  }
  return { codes, at };
}
