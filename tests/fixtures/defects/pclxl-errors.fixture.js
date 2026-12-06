/**
 * Defective PCL XL jobs (User Story 5, FR-060–FR-063): one job per kind of defect, each with the
 * diagnostic it must produce (code, the PCL XL error name from XL20 App. K where the reference
 * has one, and the byte offset), and regions that must still carry ink because the rest of the
 * page is drawn. Units are 600 per inch, so one user unit is one device dot at 600 dpi.
 *
 * The file lives outside tests/fixtures/synthetic/ because it holds several jobs; it is read by
 * tests/unit/pclxl-errors.test.js.
 */
import { XlWriter, xlJob, xlHeader, fontHeader, brSegment } from '../../helpers/pxl-builder.js';
import { bytes as cat, UEL, pjl } from '../../helpers/pcl-builder.js';
import { OPERATORS, DATA_TYPES, ATTRIBUTES } from '../../../src/lib/pclxl/registry.js';

/** A reserved operator tag (vendor-unique operators use the reserved range, XL20 §2.3). */
const VENDOR_OP = [...Array(0x7f).keys()].map((i) => 0x41 + i).find((t) => !OPERATORS.has(t));
/** A byte in the data type range that is no data type. */
const BAD_TYPE = [...Array(0x30).keys()].map((i) => 0xc0 + i).find((t) => !DATA_TYPES.has(t));
/** An attribute ID that no reference defines. */
const BAD_ATTR = [...Array(255).keys()].map((i) => i + 1).find((i) => !ATTRIBUTES.has(i));

/** A black square that must be drawn after each defect: 1 inch at (2, 2) inch. */
const AFTER = [1200, 1200, 1800, 1800];
/** Ink check of that square. */
const INK_AFTER = { page: 1, x: 1400, y: 1400, width: 200, height: 200, min: 30000 };

/**
 * Builds a one-page job; `defect` writes the defect and returns nothing. The position of the
 * defect in the body is recorded with `mark()`.
 * @param {(w: XlWriter, mark: () => void) => void} defect Writes the defect inside the page.
 * @param {{before?: (w: XlWriter, mark: () => void) => void, end?: boolean}} [o] Operators
 *   before BeginPage; `end: false` leaves the job without EndPage and session end (truncated).
 * @returns {{bytes: Uint8Array, at: number}} Job and the job offset of the mark.
 */
function job(defect, o = {}) {
  const w = new XlWriter();
  let pos = -1;
  const mark = () => {
    pos = w.out.length;
  };
  w.beginSession().openDataSource();
  o.before?.(w, mark);
  w.beginPage({ size: 'eLetterPaper' });
  w.source('pen', null).source('brush', 0);
  defect(w, mark);
  if (o.end === false) return { bytes: xlJob(w), at: bodyStart(xlJob(w)) + pos, cut: true };
  w.source('brush', 0).rect(AFTER);
  w.endPage().op('CloseDataSource').op('EndSession');
  const bytes = xlJob(w);
  return { bytes, at: bodyStart(bytes) + pos };
}

/**
 * Job offset where the operators start: after the stream header line.
 * @param {Uint8Array} b Job bytes.
 * @returns {number} Offset.
 */
function bodyStart(b) {
  const s = String.fromCharCode(...b.subarray(0, 200));
  return s.indexOf('\n', s.indexOf('HP-PCL XL')) + 1;
}

/**
 * Cuts a job after its first `n` body bytes past the mark (no UEL, no EndPage).
 * @param {{bytes: Uint8Array, at: number}} j Job.
 * @param {number} n Bytes to keep after the mark.
 * @returns {Uint8Array} Truncated job.
 */
const cut = (j, n) => j.bytes.subarray(0, j.at + n);

const vendor = job((w, mark) => {
  mark();
  w.raw(VENDOR_OP);
});
const unknownAttr = job((w, mark) => {
  w.attr('BoundingBox', 'uint16_box', [100, 100, 200, 200]);
  mark();
  w.value('ubyte', 1).raw(0xf8, BAD_ATTR).op('Rectangle');
});
const badType = job((w, mark) => {
  mark();
  w.raw(BAD_TYPE);
});
const missing = job((w, mark) => {
  mark();
  w.op('Rectangle');
});
const illegal = job((w, mark) => {
  mark();
  w.attr('BoundingBox', 'uint16_box', [100, 100, 200, 200]).attr('GrayLevel', 'ubyte', 0).op('Rectangle');
});
const outside = job(() => {}, {
  before: (w, mark) => {
    w.source('brush', 0);
    mark();
    w.rect([100, 100, 200, 200]);
  },
});

// an 8-bit gray image of 64 × 64 dots whose data ends after 32 rows
const gray = new Uint8Array(64 * 64).fill(0);
const imageFull = job((w, mark) => {
  w.attr('PageOrigin', 'uint16_xy', [0, 0]).op('SetPageOrigin');
  w.colorSpace('eGray');
  w.attr('Point', 'uint16_xy', [600, 600]).op('SetCursor');
  mark();
  w.image({ width: 64, height: 64, depth: 'e8Bit', dest: [64, 64], rows: gray });
}, { end: false });
// the header of the image, the ReadImage attributes and tag, 0xFA and the length: 5 + data
const imageHead = imageFull.bytes.length - imageFull.at - gray.length - 1;
const truncImage = { bytes: cut(imageFull, imageHead + 64 * 32), at: imageFull.at };

// a font header announced as 200 bytes, of which only the first 30 arrive
const fh = fontHeader({ scaling: 'bitmap', segments: [brSegment(300)] });
const truncFont = job((w, mark) => {
  mark();
  w.attr('FontName', 'ubyte_array', 'Cut'.padEnd(16)).attr('FontFormat', 'ubyte', 0).op('BeginFontHeader');
  w.attr('FontHeaderLength', 'uint16', 200).op('ReadFontHeader').data(fh.subarray(0, 30));
  w.op('EndFontHeader');
});

const asciiHeader = xlHeader({ binding: "'" });
const ascii = {
  bytes: cat(UEL, pjl('ENTER LANGUAGE=PCLXL'), asciiHeader, 'BeginSession\r\n', UEL),
  at: UEL.length + pjl('ENTER LANGUAGE=PCLXL').length,
};

// ENTER LANGUAGE=PCLXL, then operators without a stream header
const noHeaderBody = new XlWriter().beginSession().bytes();
const noHeader = {
  bytes: cat(UEL, pjl('ENTER LANGUAGE=PCLXL'), noHeaderBody, UEL),
  at: UEL.length + pjl('ENTER LANGUAGE=PCLXL').length,
};

const jpeg = job((w, mark) => {
  w.colorSpace('eGray');
  w.attr('Point', 'uint16_xy', [600, 600]).op('SetCursor');
  w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit')
    .attr('SourceWidth', 'uint16', 8).attr('SourceHeight', 'uint16', 8)
    .attr('DestinationSize', 'uint16_xy', [80, 80]).op('BeginImage');
  w.attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 8).attr('CompressMode', 'ubyte', 'eJPEGCompression')
    .op('ReadImage');
  mark(); // the data block
  w.data(Uint8Array.of(0xff, 0xd8, 1, 2, 3, 4, 5, 6, 7, 8));
  w.op('EndImage');
});

// print-quality operators twice each and a session that asks for error reports (FR-063, FR-081)
const ignoredW = new XlWriter();
ignoredW.attr('Measure', 'ubyte', 'eInch').attr('UnitsPerMeasure', 'uint16_xy', [600, 600])
  .attr('ErrorReport', 'ubyte', 'eBackChannel').op('BeginSession').openDataSource();
ignoredW.beginPage({ size: 'eLetterPaper' });
for (let k = 0; k < 2; k++) {
  ignoredW.attr('DeviceMatrix', 'ubyte', 0).op('SetHalftoneMethod');
  ignoredW.attr('ColorTreatment', 'ubyte', 0).op('SetColorTreatment');
  ignoredW.op('SetNeutralAxis').op('SetColorTrapping').op('SetAdaptiveHalftoning');
}
ignoredW.source('pen', null).source('brush', 0).rect(AFTER).endPage().op('CloseDataSource').op('EndSession');
const ignored = xlJob(ignoredW);

/**
 * The defect jobs.
 * @type {{name: string, description: string, bytes: Uint8Array,
 *   expect: {diagnostics: {code: string, at?: number, message?: RegExp, severity?: string, count?: number}[],
 *   pages?: number, ink?: object[], absent?: string[]}}[]} `absent`: codes that must not be reported.
 */
export const cases = [
  {
    name: 'vendor-operator', description: 'a vendor-unique operator inside a page', bytes: vendor.bytes,
    expect: { pages: 1, diagnostics: [{ code: 'unknownXlTag', at: vendor.at, message: /IllegalTag.*vendor-unique/ }], ink: [INK_AFTER] },
  },
  {
    name: 'unknown-attribute', description: 'an attribute ID no reference defines', bytes: unknownAttr.bytes,
    expect: { pages: 1, diagnostics: [{ code: 'unknownXlTag', message: new RegExp(`IllegalAttribute: unknown attribute ${BAD_ATTR}`) }], ink: [INK_AFTER] },
  },
  {
    name: 'unknown-data-type', description: 'a byte in the data type range that is no data type', bytes: badType.bytes,
    expect: { pages: 1, diagnostics: [{ code: 'unknownXlTag', at: badType.at, message: /IllegalTag/ }], ink: [INK_AFTER] },
  },
  {
    name: 'missing-attribute', description: 'Rectangle without BoundingBox', bytes: missing.bytes,
    expect: { pages: 1, diagnostics: [{ code: 'xlAttribute', at: missing.at, message: /MissingAttribute: Rectangle needs BoundingBox/ }], ink: [INK_AFTER] },
  },
  {
    name: 'illegal-attribute', description: 'Rectangle with GrayLevel', bytes: illegal.bytes,
    expect: { pages: 1, diagnostics: [{ code: 'xlAttribute', at: illegal.at, message: /IllegalAttribute: GrayLevel/ }], ink: [INK_AFTER] },
  },
  {
    name: 'paint-outside-page', description: 'SetBrushSource and Rectangle between the session start and BeginPage', bytes: outside.bytes,
    expect: { pages: 1, diagnostics: [{ code: 'xlSequence', at: outside.at, message: /IllegalOperatorSequence/ }], ink: [INK_AFTER] },
  },
  {
    name: 'truncated-image', description: 'the job ends in the middle of the data of an image', bytes: truncImage.bytes,
    expect: {
      pages: 1, diagnostics: [{ code: 'truncated', message: /MissingData/ }],
      // the upper half of the image (rows 0–31 at 600 dpi, cursor at 1 inch) is drawn
      ink: [{ page: 1, x: 600, y: 600, width: 64, height: 32, min: 64 * 32 - 64 }],
    },
  },
  {
    name: 'truncated-font-header', description: 'a font header shorter than FontHeaderLength', bytes: truncFont.bytes,
    expect: { pages: 1, diagnostics: [{ code: 'xlAttribute', message: /IllegalFontData|MissingData/ }], ink: [INK_AFTER] },
  },
  {
    name: 'ascii-binding', description: 'a stream in the ASCII binding', bytes: ascii.bytes,
    expect: { pages: 0, diagnostics: [{ code: 'unsupportedBinding', at: ascii.at, message: /ASCII binding/ }], absent: ['unsupportedLanguage'] },
  },
  {
    name: 'no-stream-header', description: 'PCL XL operators after ENTER LANGUAGE without a stream header', bytes: noHeader.bytes,
    expect: { pages: 0, diagnostics: [{ code: 'malformedXlHeader', at: noHeader.at, message: /IllegalStreamHeader/ }], absent: ['unsupportedLanguage'] },
  },
  {
    name: 'jpeg-decode', description: 'a JPEG image block that cannot be decoded', bytes: jpeg.bytes,
    expect: { pages: 1, diagnostics: [{ code: 'jpegDecode', at: jpeg.at }], ink: [INK_AFTER] },
  },
  {
    name: 'ignored-features', description: 'print-quality operators and ErrorReport, reported once each', bytes: ignored,
    expect: {
      pages: 1,
      diagnostics: ['SetHalftoneMethod', 'SetColorTreatment', 'SetNeutralAxis', 'SetColorTrapping', 'SetAdaptiveHalftoning', 'ErrorReport']
        .map((n) => ({ code: 'xlFeatureIgnored', message: new RegExp(`^${n} `), count: 1, severity: 'info' })),
      ink: [INK_AFTER],
    },
  },
];
