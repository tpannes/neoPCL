/**
 * Decoded details of one command for the inspector (FR-052): the meaning of its value and the
 * fields of its data block — font headers (IG 10), character descriptors (IG 11), symbol set
 * definitions (IG 12-6), raster rows (IG 13), Configure Image Data and palette entries
 * (IG 14-15, 14-36), user patterns (IG 16-18) and macros (IG 18) — together with the byte range
 * of the data block for the hex view and links to related commands.
 */

import { REGISTRY, BY_KEY } from './registry/index.js';
import { FLAG } from './command-index.js';
import { decodeFontHeader, HEADER_FORMATS, symbolSetName } from '../fonts/soft-font.js';
import { readSegments, readTrueTypeChar } from '../fonts/truetype.js';
import { decodeCid, COLOR_SPACES, ENCODINGS } from '../color/color.js';
import { decodeCrd } from '../raster/crd.js';
import { decodeUserPattern } from '../color/patterns.js';

const ID = Object.fromEntries(['*cD', '*cE', '&fY', '&fX', '*bM', '*rA', '*rC', '*rB', '*bW', '*bV', '*vA', '*vB', '*vC', '*rS', '*cG', 'E', '%X', '*gW']
  .map((k) => [k, BY_KEY.get(k).id]));

/** How far back a related setting (font ID, character code, compression) is looked for. */
const LOOK_BACK = 200000;

/**
 * @typedef {object} DetailField
 * @property {string} name Field name.
 * @property {string} value Value as text.
 */

/**
 * @typedef {object} CommandDecoding
 * @property {DetailField[]} fields Decoded fields.
 * @property {{offset: number, length: number}|null} dataBlock Byte range of the data block.
 * @property {{label: string, row: number}[]} links Related commands (e.g. the font ID in effect).
 * @property {{fontId: number, code: number}|null} glyph Character to preview, if any.
 * @property {boolean} raster True if a raster image preview belongs to the command.
 * @property {number|null} patternId User pattern to preview, if any.
 */

/**
 * Finds the last earlier row with a given registry entry.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row to start before.
 * @param {number} id Registry id.
 * @param {number} [stop] Do not look before this row.
 * @param {number} [value] Only a row with this value.
 * @returns {number} Row, or −1.
 */
export function findBack(c, row, id, stop = Math.max(0, row - LOOK_BACK), value = undefined) {
  for (let r = row - 1; r >= stop; r--) if (c.registryId[r] === id && (value === undefined || c.value[r] === value)) return r;
  return -1;
}

/**
 * Decodes a command row.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row.
 * @param {Uint8Array} bytes Bytes of the row (its first part at least).
 * @param {import('./resource-store.js').ResourceStore} store Resources of the job.
 * @returns {CommandDecoding} Decoding.
 */
export function decodeCommand(c, row, bytes, store) {
  const e = REGISTRY[c.registryId[row]];
  const value = Number.isNaN(c.value[row]) ? null : c.value[row];
  const out = { fields: [], dataBlock: null, links: [], glyph: null, raster: false, patternId: null };
  const f = (name, v) => out.fields.push({ name, value: String(v) });
  if (!e) return out;
  if (value !== null && c.kind[row] === 1) {
    const meaning = e.values?.[value];
    f('Value', `${value}${e.unit ? ` ${e.unit}` : ''}${meaning ? ` — ${meaning}` : ''}`);
  }
  const link = (label, r) => {
    if (r >= 0) out.links.push({ label, row: r });
  };

  if (e.dataKind) {
    // the sign of a CRD length is ignored (IG 15-2), as in the tokenizer
    const declared = Math.max(0, Math.trunc(e.absLength ? Math.abs(value ?? 0) : value ?? 0));
    const truncated = (c.flags[row] & FLAG.truncated) !== 0;
    // a block cut off by the end of the job starts after the terminator of its escape sequence
    const head = truncated ? headerLength(bytes) : c.size[row] - declared;
    const length = Math.max(0, Math.min(declared, c.size[row] - head));
    out.dataBlock = { offset: c.offset[row] + head, length };
    f('Data bytes', length);
    if (length < declared) f('Declared length', declared);
    const data = bytes.subarray(head, head + length);
    decodeData(e.dataKind, data, c, row, store, out, f, link, length);
  }

  switch (e.key) {
    case '*cE': {
      const r = findBack(c, row, ID['*cD']);
      if (r >= 0) link('Font ID', r);
      break;
    }
    case '&fX': {
      // a string ID set by Esc&n#W is noted while indexing (IG A-2)
      const id = store.macroNames?.get(c.offset[row]) ?? macroIdAt(c, row);
      if (id !== null) f('Macro ID', typeof id === 'string' ? `"${id}"` : id);
      if (value === 0 || value === 1) {
        const other = value === 0 ? findForward(c, row, ID['&fX'], 1) : findBack(c, row, ID['&fX'], undefined, 0);
        if (other >= 0) {
          link(value === 0 ? 'End of definition' : 'Start of definition', other);
          const first = value === 0 ? row + 1 : other + 1;
          const last = value === 0 ? other - 1 : row - 1;
          f('Body', `rows ${first}–${last} (${Math.max(0, last - first + 1)} commands)`);
        }
      } else if (value >= 2 && value <= 4 && id !== null) {
        const m = store.get('macro', id, c.offset[row]);
        if (m) {
          link('Macro definition', m.firstRow - 1);
          f('Body', `${m.end - m.start} bytes`);
        } else f('Problem', `macro ${id} is not defined here`);
      }
      break;
    }
    case '*vI': {
      const comps = ['*vA', '*vB', '*vC'].map((k) => {
        const r = findBack(c, row, ID[k], Math.max(0, row - 16));
        return r >= 0 ? c.value[r] : 0;
      });
      f('Color components', comps.join(', '));
      break;
    }
    case '*rA':
    case '*rC':
    case '*rB':
    case '*bM':
    case '*rS':
      out.raster = rasterRange(c, row, store) !== null;
      break;
    case '*cG':
      out.patternId = value;
      break;
    default:
  }
  if ((c.flags[row] & FLAG.inMacro) !== 0) link('Start of macro definition', findBack(c, row, ID['&fX'], undefined, 0));
  return out;
}

/**
 * Decodes the data block of a command.
 * @param {string} kind Data kind from the registry.
 * @param {Uint8Array} data Data bytes (possibly only the first part).
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row.
 * @param {import('./resource-store.js').ResourceStore} store Resources.
 * @param {CommandDecoding} out Result to fill.
 * @param {(name: string, v: *) => void} f Adds a field.
 * @param {(label: string, r: number) => void} link Adds a link.
 * @param {number} [length] Length of the whole block (`data` may be its first part).
 * @returns {void}
 */
function decodeData(kind, data, c, row, store, out, f, link, length = data.length) {
  if (kind === 'fontHeader') {
    const fr = findBack(c, row, ID['*cD']);
    if (fr >= 0) {
      f('Font ID', c.value[fr]);
      link('Font ID', fr);
    }
    const { header, error } = decodeFontHeader(data);
    if (!header) {
      f('Problem', error);
      return;
    }
    f('Format', `${header.format} (${HEADER_FORMATS[header.format] ?? 'unknown'})`);
    const names = {
      name: 'Name', fontType: 'Font type', spacing: 'Spacing', symbolSetName: 'Symbol set', pitch: 'Pitch (quarter dots)',
      height: 'Height (quarter dots)', style: 'Style', strokeWeight: 'Stroke weight', typeface: 'Typeface', baseline: 'Baseline',
      cellWidth: 'Cell width', cellHeight: 'Cell height', orientation: 'Orientation', firstCode: 'First code', lastCode: 'Last code',
      xResolution: 'X resolution', yResolution: 'Y resolution', underlinePosition: 'Underline position', underlineThickness: 'Underline thickness',
    };
    for (const [k, label] of Object.entries(names)) {
      if (header[k] !== undefined) f(label, k === 'spacing' ? `${header[k]} (${header[k] === 0 ? 'fixed' : 'proportional'})` : header[k]);
    }
    if (header.format === 15 || header.format === 16) {
      const { segments, error: segError } = readSegments(data, header.format);
      f('Segments', [...segments].map(([id, d]) => `${id} (${d.length} bytes)`).join(', ') || '—');
      if (segError) f('Problem', segError);
    }
  } else if (kind === 'charDescriptor') {
    const fr = findBack(c, row, ID['*cD']);
    const cr = findBack(c, row, ID['*cE']);
    if (fr >= 0) {
      f('Font ID', c.value[fr]);
      link('Font ID', fr);
    }
    if (cr >= 0) {
      const code = c.value[cr];
      f('Character code', `${code} (0x${code.toString(16).toUpperCase().padStart(2, '0')})`);
      link('Character code', cr);
    }
    if (fr >= 0 && cr >= 0) out.glyph = { fontId: c.value[fr], code: c.value[cr] };
    if (data.length < 4) return;
    const s16 = (i) => (((data[i] << 8) | data[i + 1]) << 16) >> 16;
    f('Format', data[0]);
    f('Continuation', data[1]);
    if (data[1]) return;
    if (data[0] === 4 && data.length >= 16) {
      f('Class', `${data[3]} (${data[3] === 2 ? 'compressed' : 'uncompressed'})`);
      f('Orientation', data[4]);
      f('Left offset', s16(6));
      f('Top offset', s16(8));
      f('Width', (data[10] << 8) | data[11]);
      f('Height', (data[12] << 8) | data[13]);
      f('Delta X (quarter dots)', s16(14));
    } else if (data[0] === 15) {
      f('Class', data[3]);
      const tt = readTrueTypeChar(data);
      if (tt) {
        f('Glyph index', tt.gid);
        f('Glyph data bytes', tt.data.length);
      }
    }
  } else if (kind === 'symbolSet') {
    if (data.length < 18) {
      f('Problem', `symbol set header too short (${data.length} bytes)`);
      return;
    }
    const u16 = (i) => (data[i] << 8) | data[i + 1];
    f('Header size', u16(0));
    f('Symbol set', symbolSetName(u16(2)));
    f('Format', `${data[4]} (${{ 1: 'MSL', 3: 'Unicode' }[data[4]] ?? 'unknown'})`);
    f('Type', data[5]);
    f('First code', u16(6));
    f('Last code', u16(8));
  } else if (kind === 'eet') {
    // Escapement Encapsulated Text (IG 5-14): format byte, then character + SINT16 escapement
    if (data.length < 1) return;
    f('Format', `${data[0]}${data[0] === 0 ? ' (CAP relative escapements)' : ' (not supported: ignored)'}`);
    f('Characters', Math.floor((length - 1) / 3));
  } else if (kind === 'raster') {
    const range = rasterRange(c, row, store);
    out.raster = range !== null;
    // the method and row the interpreter used at a transfer (a macro call restores the method
    // of its caller; a Y offset skips rows), else the last method sent
    const taken = transferAt(c, row, store);
    const method = taken ? taken.method : compressionAt(c, row, store);
    f('Compression method', `${method} (${REGISTRY[ID['*bM']].values[method] ?? 'unknown'})`);
    if (range) {
      let n = 0;
      if (taken) n = taken.row;
      else for (let r = range.first; r <= row; r++) if (c.registryId[r] === ID['*bW']) n++;
      f('Row in image', c.registryId[row] === ID['*bW'] ? n : '—');
      link('Start of raster graphics', range.start);
    }
  } else if (kind === 'cid') {
    const { palette, error } = decodeCid(data);
    if (!palette) {
      f('Problem', error);
      return;
    }
    f('Color space', COLOR_SPACES[palette.spaceCode]);
    f('Pixel encoding', ENCODINGS[palette.encoding]);
    f('Bits per index', palette.bitsPerIndex);
    f('Bits per primary', palette.bitsPerPrimary.join(', '));
    if (data.length >= 18) {
      f('White reference', palette.white.join(', '));
      f('Black reference', palette.black.join(', '));
    }
  } else if (kind === 'crd') {
    // Configure Raster Data (IG 15): format 2 is decoded; other formats are named only
    if (data.length < 1) return;
    const { crd, error, format } = decodeCrd(data);
    f('Format', `${data[0]}${format !== undefined ? ' (not supported: ignored)' : ''}`);
    if (error) f('Problem', error);
    if (!crd) return;
    for (const k of crd.comps) f(`Component ${k.name}`, `${k.h} × ${k.v} ppi, ${k.levels} levels`);
  } else if (kind === 'alphaId') {
    // Alphanumeric ID (IG A-2): operation byte, then the string ID
    if (data.length < 1) return;
    const ops = { 0: 'set font ID', 1: 'associate font ID', 2: 'select primary font', 3: 'select secondary font', 4: 'set macro ID', 5: 'associate macro ID', 20: 'delete font association', 21: 'delete macro association', 100: 'media select' };
    f('Operation', `${data[0]} (${ops[data[0]] ?? 'unknown'})`);
    f('String ID', `"${String.fromCharCode(...data.subarray(1))}"`);
  } else if (kind === 'logicalPage') {
    // Define Logical Page: offsets, orientation, size in decipoints (PCLParaphernalia)
    if (data.length !== 10) {
      f('Problem', `10 data bytes expected, not ${data.length}`);
      return;
    }
    const v = new DataView(data.buffer, data.byteOffset, 10);
    f('Left offset', `${v.getInt16(0)} decipoints`);
    f('Top offset', `${v.getInt16(2)} decipoints`);
    f('Orientation', data[4]);
    f('Width', `${v.getUint16(6)} decipoints`);
    f('Length', `${v.getUint16(8)} decipoints`);
  } else if (kind === 'pattern') {
    const pr = findBack(c, row, ID['*cG']);
    if (pr >= 0) {
      f('Pattern ID', c.value[pr]);
      link('Pattern ID', pr);
      out.patternId = c.value[pr];
    }
    if (data.length < 8) {
      f('Problem', `pattern too short (${data.length} bytes)`);
      return;
    }
    f('Format', data[0]);
    f('Continuation', data[1]);
    f('Pixel encoding (bits per pixel)', data[2]);
    f('Height', (data[4] << 8) | data[5]);
    f('Width', (data[6] << 8) | data[7]);
    if (data[0] === 20 && data.length >= 12) {
      f('X resolution', (data[8] << 8) | data[9]);
      f('Y resolution', (data[10] << 8) | data[11]);
    }
    const { error } = decodeUserPattern(data);
    if (error) f('Problem', error);
  }
}

/**
 * The compression method in effect at a raster row (IG 13-12): the last `Esc*bM` before it,
 * also one sent before Start Raster Graphics, or the method of a CRD format 6 block (noted while
 * indexing); End Raster Graphics (`Esc*rC`), a reset and a UEL return it to 0.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row.
 * @param {import('./resource-store.js').ResourceStore} store Resources (CRD methods).
 * @returns {number} Method.
 */
function compressionAt(c, row, store) {
  const stop = Math.max(0, row - LOOK_BACK);
  for (let r = row - 1; r >= stop; r--) {
    const id = c.registryId[r];
    if (id === ID['*bM']) return c.value[r];
    if (id === ID['*gW'] && store?.crdMethods?.has(c.offset[r])) return store.crdMethods.get(c.offset[r]);
    if (id === ID['*rC'] || id === ID.E || id === ID['%X']) return 0;
  }
  return 0;
}

/**
 * The raster image the interpreter took a row in while indexing.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row.
 * @param {import('./resource-store.js').ResourceStore} [store] Resources (raster blocks).
 * @returns {object|null} Raster block (see ResourceStore.rasterBlocks).
 */
function rasterBlockAt(c, row, store) {
  const at = c.offset[row];
  return store?.rasterBlocks?.find((b) => b.start <= at && (at < b.end || (at === b.end && b.endCommand))) ?? null;
}

/**
 * The compression method and the row in the image (from 1) of a raster transfer, as the
 * interpreter took them while indexing.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row of `Esc*b#W` or `Esc*b#V`.
 * @param {import('./resource-store.js').ResourceStore} [store] Resources (raster blocks).
 * @returns {{method: number, row: number}|null} Method and row, or null if not known.
 */
function transferAt(c, row, store) {
  const id = c.registryId[row];
  if (id !== ID['*bW'] && id !== ID['*bV']) return null;
  const block = rasterBlockAt(c, row, store);
  const at = c.offset[row];
  const mark = block?.marks.findLast((m) => m.at <= at);
  if (!mark) return null;
  // the transfers after the mark take the same number of rows each
  let k = 0;
  for (let r = c.rowAt(mark.at); r >= 0 && r < row; r++) if (c.registryId[r] === ID['*bW']) k++;
  return { method: mark.method, row: mark.row + k * mark.step + 1 };
}

/**
 * Finds the next row with a registry entry and value.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row to start after.
 * @param {number} id Registry id.
 * @param {number} value Value.
 * @returns {number} Row, or −1.
 */
function findForward(c, row, id, value) {
  const end = Math.min(c.length, row + 1 + LOOK_BACK * 10);
  for (let r = row + 1; r < end; r++) if (c.registryId[r] === id && c.value[r] === value) return r;
  return -1;
}

/**
 * The macro ID in effect at a row (last `Esc&f#Y` before it).
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row.
 * @returns {number|null} Macro ID.
 */
export function macroIdAt(c, row) {
  const r = findBack(c, row + 1, ID['&fY']);
  return r >= 0 ? c.value[r] : null;
}

/**
 * The rows of the raster image a row belongs to: from Start Raster Graphics (or the first
 * transfer if the start was implicit) to End Raster Graphics. The image the interpreter took
 * while indexing decides where it starts and ends: commands it ignores in raster mode (a
 * second start, a color) do not end it.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} row Row.
 * @param {import('./resource-store.js').ResourceStore} [store] Resources (raster blocks).
 * @returns {{start: number, first: number, last: number}|null} Start row, first and last row of
 *   the raster block, or null if the row is not part of one.
 */
export function rasterRange(c, row, store) {
  const isRaster = (r) => REGISTRY[c.registryId[r]]?.group === 'raster';
  if (!isRaster(row)) return null;
  const block = rasterBlockAt(c, row, store);
  if (block) {
    const start = c.rowAt(block.start);
    const end = Number.isFinite(block.end) ? c.rowAt(block.end) : -1;
    const last = end < 0 ? c.length - 1 : block.endCommand ? end : end - 1;
    if (start >= 0 && start <= row && row <= last) {
      // the raster settings sent just before the start belong to the image too
      let first = start;
      while (first > 0 && isRaster(first - 1) && c.registryId[first - 1] !== ID['*rC'] && c.registryId[first - 1] !== ID['*rB']) first--;
      return { start, first, last };
    }
  }
  let first = row;
  const isEnd = (r) => c.registryId[r] === ID['*rC'] || c.registryId[r] === ID['*rB'];
  if (isEnd(row)) first = row; // an end belongs to the block before it
  while (first > 0 && isRaster(first - 1) && c.registryId[first] !== ID['*rA'] && !isEnd(first - 1)) first--;
  let last = row;
  while (last + 1 < c.length && isRaster(last + 1) && !isEnd(last) && c.registryId[last + 1] !== ID['*rA']) last++;
  let start = -1;
  for (let r = first; r <= last; r++) {
    if (c.registryId[r] === ID['*rA'] || c.registryId[r] === ID['*bW'] || c.registryId[r] === ID['*bV']) {
      start = r;
      break;
    }
  }
  return start < 0 ? null : { start, first, last };
}

/**
 * Length of the escape sequence part of a row: up to and including its upper-case terminator.
 * @param {Uint8Array} bytes Bytes of the row.
 * @returns {number} Bytes before the data block.
 */
function headerLength(bytes) {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] >= 0x40 && bytes[i] <= 0x5e) return i + 1;
  return bytes.length;
}
