/**
 * PCL XL user-defined streams (XL20 §5.11; XL21 §4): streams defined in the session (one with
 * its own stream header, one sent in two ReadStream blocks with an operator split between the
 * blocks), ExecStream on two pages, a nested ExecStream, RemoveStream and a stream that executes
 * itself. Units are 600 per inch, so one user unit is one device dot.
 */
import { XlWriter, xlSession, xlHeader } from '../../helpers/pxl-builder.js';

/**
 * Operators of a stream body.
 * @param {(w: XlWriter) => void} draw Writes the operators.
 * @param {boolean} [header] Start with a stream header.
 * @returns {Uint8Array} Bytes.
 */
function body(draw, header = false) {
  const w = new XlWriter();
  draw(w);
  const ops = w.bytes();
  if (!header) return ops;
  const h = Uint8Array.from(xlHeader(), (c) => c.charCodeAt(0));
  const out = new Uint8Array(h.length + ops.length);
  out.set(h);
  out.set(ops, h.length);
  return out;
}

/**
 * Defines a stream, its data split into blocks at the given positions.
 * @param {XlWriter} w Writer.
 * @param {string} name Stream name.
 * @param {Uint8Array} data Stream data.
 * @param {number[]} [cuts] Positions where a new ReadStream block starts.
 * @returns {void}
 */
function stream(w, name, data, cuts = []) {
  w.attr('StreamName', 'ubyte_array', name).op('BeginStream');
  const at = [0, ...cuts, data.length];
  for (let i = 0; i + 1 < at.length; i++) {
    const part = data.subarray(at[i], at[i + 1]);
    w.attr('StreamDataLength', 'uint32', part.length).op('ReadStream').data(part, true);
  }
  w.op('EndStream');
}

const box = body((w) => w.source('brush', 0).rect([100, 100, 300, 300]), true);
const nest = body((w) => {
  w.attr('StreamName', 'ubyte_array', 'Box').op('ExecStream');
  w.source('brush', 0).rect([400, 100, 600, 300]);
});
const split = body((w) => w.source('brush', 0).rect([700, 100, 900, 300]));
const loop = body((w) => w.attr('StreamName', 'ubyte_array', 'Loop').op('ExecStream'));

export const description = 'stream definitions, ExecStream on two pages, nesting, RemoveStream, recursion';
export const bytes = xlSession((w) => {
  stream(w, 'Box', box);
  stream(w, 'Nest', nest);
  stream(w, 'Split', split, [7]);
  stream(w, 'Loop', loop);
  w.beginPage({ size: 'eLetterPaper' });
  w.source('pen', null);
  w.attr('StreamName', 'ubyte_array', 'Nest').op('ExecStream');
  w.attr('StreamName', 'ubyte_array', 'Split').op('ExecStream');
  w.endPage();
  w.beginPage({ size: 'eLetterPaper' });
  w.source('pen', null);
  w.attr('PageOrigin', 'uint16_xy', [0, 1000]).op('SetPageOrigin');
  w.attr('StreamName', 'ubyte_array', 'Box').op('ExecStream');
  w.attr('StreamName', 'ubyte_array', 'Loop').op('ExecStream');
  w.attr('StreamName', 'ubyte_array', 'Box').op('RemoveStream');
  w.attr('StreamName', 'ubyte_array', 'Box').op('ExecStream');
  w.endPage();
});
export const expect = {
  pages: 2,
  errors: 0,
  pixels: [
    { page: 1, x: 200, y: 200, rgb: [0, 0, 0] },
    { page: 1, x: 500, y: 200, rgb: [0, 0, 0] },
    { page: 1, x: 800, y: 200, rgb: [0, 0, 0] },
    { page: 1, x: 200, y: 1200, rgb: [255, 255, 255] },
    { page: 2, x: 200, y: 1200, rgb: [0, 0, 0] },
    { page: 2, x: 200, y: 200, rgb: [255, 255, 255] },
  ],
};
