/**
 * PCL XL page interpreter (render mode; research X5–X9): walks the rows of one page (BeginPage …
 * EndPage) as the scanner returns them, keeps the graphics state and turns the paint operators
 * into display list marks for the rasterizer — `path` marks for filled and stroked paths, `raster`
 * marks for images whose matrix keeps them upright (quarter turns), `image` marks for any other
 * image matrix. Every mark carries the command row of the operator that drew it (`row`) and of
 * the ExecStream that ran it (`callRow`), for the trace between page and command list.
 *
 * Print model: as in PCL 5 (rasterizer header) — paths are a black source with the pen or brush
 * color as texture; images are their pixels as source with the brush as texture; ROP3 and source
 * and pattern transparency come from the graphics state (XL20 §6.13, App. M).
 *
 * The index pass (xl-index.js) has already reported the stream's syntax problems; this pass only
 * reports what depends on drawing (undefined patterns, JPEG blocks that could not be decoded).
 */

import { OPERATORS, DATA_TYPES, XL_ERRORS } from './registry.js';
import { byName, str, num } from './attrs.js';
import { measureUnit } from './media.js';
import { scanAll } from './scanner.js';
import { multiply, rotation, isUpright, apply, applyVector, invert, defaultCtm, defaultState, pushState, meanScale, colorSpaceOf } from './state.js';
import {
  moveTo, moveToDevice, lineTo, curveTo, closeSubpath, rectangle, ellipse, roundRectangle, arc,
  fillPolygons, strokePolygons,
} from './paths.js';
import { imageFormat, newPixels, decodeBlock, averageColor, pixelColors, blockProblems, coverageProblem } from './images.js';
import { ClipRegion } from '../render/clip-region.js';
import { usesTexture, markBounds } from '../render/rasterizer.js';
import { U } from '../pcl/state.js';
import { parseFontHeader, parseChar, XlTrueType, residentFont, xlUserFont } from './fonts.js';
import { charKey, marksPage, patternVersion, decodeScanLines, streamEvents, streamJpegKey, streamOffset, MAX_STREAM_DEPTH } from './xl-index.js';
import { substituteFont } from '../fonts/substitutes.js';
import { substituteLabel } from '../fonts/substitutes.js';
import { outlinePolygons } from '../fonts/truetype.js';
import { unicodeTable } from '../fonts/symbol-sets.js';
import { UNICODE_SET } from '../text/encoding.js';
import { Passthrough } from './passthrough.js';

/** Deepest ExecStream nesting (XL20 §5.11 leaves it to the device; neoPCL stops here). */
/** Parsed downloaded fonts, per stored font definition. */
const FONTS = new WeakMap();
/** Parsed downloaded characters, per stored character definition. */
const CHARS = new WeakMap();
/** Palette of glyph bitmaps: clear dots white (transparent), set dots black. */
const GLYPH_PALETTE = [[255, 255, 255], [0, 0, 0]];
/** Average colors of raster patterns, per stored pattern definition. */
const PATTERN_COLORS = new WeakMap();
const PATTERN_TEXELS = new WeakMap();
/** Operators that read point data from the data source when their points are not attributes. */
const POINT_DATA = new Set(['LinePath', 'LineRelPath', 'BezierPath', 'BezierRelPath']);
/** Operators whose embedded data block is read by this pass. */
const READS_DATA = new Set([...POINT_DATA, 'ReadImage', 'ScanLineRel', 'PassThrough']);

/**
 * True if an attribute value was sent as real32 (colors are then 0–1 instead of 0–255).
 * @param {{type: number}|undefined} a Raw attribute.
 * @returns {boolean} Result.
 */
function isReal(a) {
  return DATA_TYPES.get(a?.type)?.elem === 'real32';
}

/**
 * Interprets the pages of a PCL XL stream.
 */
export class XlInterpreter {
  /**
   * @param {{store: import('../pcl/resource-store.js').ResourceStore, page: object,
   *   deviceDpi: number, textOnly?: boolean,
   *   jpeg?: Map<number, {width: number, height: number, pixels: Uint8ClampedArray}|null>}} o
   *   Resource store of the index, the page entry, the device resolution, and decoded JPEG blocks
   *   by the offset of their data.
   */
  constructor(o) {
    this.o = o;
    this.store = o.store;
    this.page = o.page;
    this.dpi = o.deviceDpi;
    /** @type {object[]} Display list. */
    this.marks = [];
    /** Pixels of images the clip hides entirely, for the inspector preview (by BeginImage row). */
    this.hidden = [];
    /** @type {object[]} Printed characters (text search; filled by the text operators). */
    this.chars = [];
    /** @type {object[]} Fonts of the printed characters (text info, index = `f` of a char). */
    this.textFonts = [];
    /** @type {Map<string, number>} Index in textFonts by font key. */
    this.textFontIndex = new Map();
    /** Characters of the passthrough interpreter already taken into the page text. */
    this.passCharCount = 0;
    /** True once an operator marked the page: later passthrough data is a snippet (XL30 §2.2.1.2). */
    this.marked = false;
    /** @type {object[]|null} Marks of the whole-job passthrough before the first PCL XL mark. */
    this.wholeMarks = null;
    /** Number of page characters that came from the whole-job passthrough. */
    this.wholeChars = 0;
    /** @type {{code: string, message: string, offset: number}[]} Problems found while drawing. */
    this.diagnostics = [];
    this.reported = new Set();
    this.row = 0;
    this.callRow = -1;
    /** Row of the ExecStream that ran the last PassThrough operator (-1: the page did). */
    this.passCall = -1;
    /** @type {string[]} Names of the streams being executed (recursion check). */
    this.streams = [];
    /** Offset of the page's ExecStream and number of operators run since (streamOffset()). */
    this.streamBase = 0;
    this.streamSeq = 0;
    this.depth = 0;
    this.pending = null;
    this.image = null;
    this.scan = null;
    const xl = this.page.xl ?? {};
    this.session = { measure: xl.measure ?? 0, units: xl.units ?? [600, 600] };
    this.dataLe = xl.dataOrg === 0 ? false : xl.dataOrg === 1 ? true : xl.littleEndian ?? true;
    const k = this.dpi / U;
    this.width = Math.round((this.page.size?.width ?? 0) * k);
    this.height = Math.round((this.page.size?.length ?? 0) * k);
    this.gs = defaultState(defaultCtm(this.session, this.page.orientation ?? 0, this.width, this.height, this.dpi), [0, 0, this.width, this.height]);
    /** @type {object[]} PushGS stack. */
    this.stack = [];
  }

  /**
   * Notes a problem once per key.
   * @param {string} code Diagnostic code.
   * @param {string} message English message.
   * @param {number} offset Offset.
   * @returns {void}
   */
  report(code, message, offset) {
    const key = `${code}|${message}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.diagnostics.push({ code, message, offset: Math.floor(offset) });
  }

  /**
   * Runs the rows of the page.
   * @param {import('./scanner.js').XlEvent[]} events Scanner rows of the page.
   * @param {number} firstRow Command row of the first event.
   * @param {(offset: number) => number} [rowAt] Command row at an offset; needed when the page
   *   defines a stream, whose operators have rows of their own between the page's rows.
   * @returns {void}
   */
  run(events, firstRow, rowAt) {
    let row = firstRow;
    for (const e of events) {
      if (rowAt) row = rowAt(e.offset);
      this.row = this.depth ? this.callRow : row;
      this.event(e);
      row++;
    }
    this.flush();
    // an image still open when the page's rows end (the job ends early) is drawn as far as its
    // data goes
    if (!this.depth && this.image) this.#endImage();
  }

  /**
   * Processes one scanner row.
   * @param {import('./scanner.js').XlEvent} e Row.
   * @returns {void}
   */
  event(e) {
    if (e.kind === 'xldata') {
      const p = this.pending;
      this.pending = null;
      if (p) this.#withData(p, e.data ?? new Uint8Array(0), e);
      return;
    }
    this.flush();
    if (e.kind !== 'xlop') return;
    const op = OPERATORS.get(e.tag);
    if (!op) return;
    // consecutive PassThrough blocks are one PCL 5 stream (XL30 §2.2); any other operator ends
    // it, also one that has no effect on the view (as in the index)
    if (op.name !== 'PassThrough') this.closePass();
    if (op.ignored) return;
    if (!this.marked && this.#firstMark(op.name, e.offset)) this.endWholeJob();
    const a = byName(e.attrs, e.tag);
    if (READS_DATA.has(op.name) && !(POINT_DATA.has(op.name) && a.NumberOfPoints === undefined)) {
      this.pending = { op: op.name, a, raw: e.attrs, at: e.offset, row: this.row };
      return;
    }
    this.op(op.name, a, e);
  }

  /**
   * True if an operator is the first mark of the page. The index decided it (`markAt`, with the
   * clip region taken into account), so pages split for whole-job passthrough agree with it;
   * without an index page the operator and the graphics state decide.
   * @param {string} name Operator name.
   * @param {number} at Offset of the operator.
   * @returns {boolean} The page is marked from this operator on.
   */
  #firstMark(name, at) {
    const markAt = this.page?.markAt;
    if (markAt === undefined) return (name === 'ExecStream' || this.gs.rop !== 0xaa) && marksPage(name, this.gs.pen.kind === 'null', !this.#fillSource(), this.gs.path.length > 0);
    return markAt !== null && at >= markAt;
  }

  /**
   * Runs an operator that waited for its data block when no block follows (the data is missing).
   * @returns {void}
   */
  flush() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.#withData(p, new Uint8Array(0), null);
  }

  /**
   * Executes an operator with its data block.
   * @param {{op: string, a: Record<string, *>, at: number, row: number}} p Pending operator.
   * @param {Uint8Array} data Data.
   * @param {object|null} e Data row (null if missing).
   * @returns {void}
   */
  #withData(p, data, e) {
    const keep = this.row;
    this.row = p.row;
    switch (p.op) {
      case 'ReadImage': this.#readImage(p.a, data, e); break;
      case 'ScanLineRel': this.#scanLines(p.a, data); break;
      case 'PassThrough': this.#passThrough(data, e?.dataOffset ?? p.at); break;
      default: this.#pointData(p.op, p.a, data, p.at); break;
    }
    this.row = keep;
  }

  /**
   * Executes one operator (XL20 chapters 5–7).
   * @param {string} name Operator name.
   * @param {Record<string, *>} a Attributes by name.
   * @param {{offset: number, attrs: object[]}} e Operator row.
   * @returns {void}
   */
  op(name, a, e) {
    const gs = this.gs;
    const at = e.offset;
    switch (name) {
      // ---------------------------------------------------------- graphics state (XL20 §6)
      case 'PushGS':
        this.stack.push(gs);
        this.gs = pushState(gs);
        break;
      case 'PopGS':
        if (this.stack.length) this.gs = this.stack.pop();
        break;
      case 'SetDefaultGS': {
        // the default graphics state has no current path (XL30 "Default Graphics State", p. 5)
        // and the page's default CTM, as at BeginPage (XL21 pp. 21, 24-25)
        const fresh = defaultState(gs.defaultCtm, gs.pageClip);
        this.gs = { ...fresh, cur: gs.cur, noCursor: gs.noCursor };
        break;
      }
      case 'OpenDataSource':
        // the byte order of the data that follows
        this.dataLe = num(a.DataOrg, 0) !== 0;
        break;
      case 'SetPageDefaultCTM':
        gs.ctm = gs.defaultCtm;
        break;
      case 'SetPageOrigin': {
        const o = a.PageOrigin ?? [0, 0];
        gs.ctm = multiply([1, 0, 0, 1, o[0], o[1]], gs.ctm);
        break;
      }
      case 'SetPageRotation': {
        // a positive angle turns the coordinate system counterclockwise (XL20 p. 141)
        gs.ctm = multiply(rotation(num(a.PageAngle, 0)), gs.ctm);
        break;
      }
      case 'SetPageScale': {
        let s = a.PageScale;
        if (!s && a.UnitsPerMeasure) {
          const u = a.UnitsPerMeasure;
          const m = measureUnit(num(a.Measure, 0));
          const m0 = measureUnit(this.session.measure);
          s = [(m / u[0]) / (m0 / (this.session.units[0] || 600)), (m / u[1]) / (m0 / (this.session.units[1] || 600))];
        }
        if (s) gs.ctm = multiply([s[0], 0, 0, s[1], 0, 0], gs.ctm);
        break;
      }
      case 'SetColorSpace':
        if (a.ColorSpace !== undefined) gs.colorSpace = colorSpaceOf(num(a.ColorSpace, 2));
        gs.palette = a.PaletteData ? Uint8Array.from(a.PaletteData) : null;
        gs.paletteDepth = num(a.PaletteDepth, 2);
        // pen and brush paint black in the new color space (XL20 §6.6)
        gs.pen = { kind: 'color', color: [0, 0, 0] };
        gs.brush = { kind: 'color', color: [0, 0, 0] };
        break;
      case 'SetPenSource':
        gs.pen = this.#source(a, e, 'NullPen');
        break;
      case 'SetBrushSource':
        gs.brush = this.#source(a, e, 'NullBrush');
        break;
      case 'SetPenWidth':
        gs.penWidth = Math.abs(num(a.PenWidth, 1));
        break;
      case 'SetLineCap':
        gs.cap = num(a.LineCapStyle, 0);
        break;
      case 'SetLineJoin':
        gs.join = num(a.LineJoinStyle, 0);
        break;
      case 'SetMiterLimit':
        gs.miter = num(a.MiterLength, 10) || 10;
        break;
      case 'SetLineDash':
        if (a.SolidLine !== undefined || !a.LineDashStyle) {
          gs.dash = null;
          gs.dashOffset = 0;
        } else {
          gs.dash = Array.from(a.LineDashStyle);
          gs.dashOffset = num(a.DashOffset, 0);
          gs.dashCtm = gs.ctm;
        }
        break;
      case 'SetFillMode':
        gs.fillMode = num(a.FillMode, 0);
        break;
      case 'SetClipMode':
        gs.clipMode = num(a.ClipMode, 0);
        break;
      case 'SetROP':
        gs.rop = num(a.ROP3, 252) & 255;
        break;
      case 'SetSourceTxMode':
        gs.sourceTx = num(a.TxMode, 0);
        break;
      case 'SetPatternTxMode':
        gs.patternTx = num(a.TxMode, 0);
        break;
      case 'SetCursor': {
        const p = a.Point ?? [0, 0];
        moveTo(gs, p[0], p[1]);
        break;
      }
      case 'SetCursorRel': {
        // NewPath leaves no cursor to move from (App. K CurrentCursorUndefined, reported by the index)
        if (gs.noCursor && !gs.cur) break;
        const p = a.Point ?? [0, 0];
        const base = gs.cur ?? apply(gs.ctm, 0, 0);
        const v = applyVector(gs.ctm, p[0], p[1]);
        moveToDevice(gs, base[0] + v[0], base[1] + v[1]);
        break;
      }
      // ------------------------------------------------------------------- clip (XL20 §6.3)
      case 'SetClipToPage':
        gs.clip = { rect: gs.pageClip.slice(), parts: null };
        gs.path = [];
        break;
      case 'SetClipRectangle': {
        const box = a.BoundingBox ?? [0, 0, 0, 0];
        const exterior = num(a.ClipRegion, 0) === 1;
        this.#checkClipMode(exterior, at);
        const pts = [];
        for (const [x, y] of [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]]) pts.push(...apply(gs.ctm, x, y));
        const upright = !exterior && isUpright(gs.ctm);
        if (upright) {
          const xs = [pts[0], pts[2], pts[4], pts[6]];
          const ys = [pts[1], pts[3], pts[5], pts[7]];
          const r = gs.clip.rect;
          gs.clip = { rect: [Math.max(r[0], Math.min(...xs)), Math.max(r[1], Math.min(...ys)), Math.min(r[2], Math.max(...xs)), Math.min(r[3], Math.max(...ys))], parts: gs.clip.parts };
        } else this.#clipPart([pts], 'nonzero', exterior, false);
        gs.path = [];
        break;
      }
      case 'SetClipReplace':
      case 'SetClipIntersect': {
        const exterior = num(a.ClipRegion, 0) === 1;
        this.#checkClipMode(exterior, at);
        const copy = gs.pathClip && gs.pathClip.path === gs.path && gs.pathClip.sig === pathSignature(gs.path) ? gs.pathClip.clip : null;
        if (copy && exterior) {
          // the outside of the copied clip: the whole clip region taken as one exterior part
          const base = name === 'SetClipReplace' ? { rect: gs.pageClip, parts: null } : gs.clip;
          gs.clip = { rect: base.rect.slice(), parts: [...(base.parts ?? []), { clip: copy, exterior: true }] };
        } else if (copy) {
          // the path is still the copy of a clip (SetPathToClip): its area is that clip exactly
          const base = name === 'SetClipReplace' ? { rect: gs.pageClip, parts: null } : gs.clip;
          const r = copy.rect;
          const b = base.rect;
          gs.clip = {
            rect: [Math.max(r[0], b[0]), Math.max(r[1], b[1]), Math.min(r[2], b[2]), Math.min(r[3], b[3])],
            parts: base.parts || copy.parts ? [...(base.parts ?? []), ...(copy.parts ?? [])] : null,
          };
        } else this.#clipPart(fillPolygons(gs.path), gs.clipMode === 1 ? 'evenodd' : 'nonzero', exterior, name === 'SetClipReplace');
        gs.path = [];
        gs.pathClip = null;
        break;
      }
      case 'SetPathToClip': {
        // the path takes the area of the clip (XL20 p. 118): the interior path clips cut to the
        // rectangle (or the rectangle itself), with the exterior clips as holes turning the other
        // way, so the path has the clip's area with either fill rule
        const { outer, holes } = clipOutlines(gs.clip);
        const sign = outer.length ? Math.sign(signedArea(outer[0])) || 1 : 1;
        const turned = [...outer.map((p) => [p, sign]), ...holes.map((p) => [p, -sign])]
          .map(([p, want]) => (Math.sign(signedArea(p)) === -want ? reversed(p) : p));
        gs.path = turned.map((pts) => ({ pts, closed: true })); // the cursor stays where it is
        gs.pathClip = { clip: gs.clip, path: gs.path, sig: pathSignature(gs.path) };
        break;
      }
      // ------------------------------------------------------------------- paths (XL20 §7.2)
      case 'NewPath':
        gs.path = [];
        gs.cur = null;
        gs.noCursor = true;
        break;
      case 'CloseSubPath':
        closeSubpath(gs);
        break;
      case 'PaintPath':
        this.#paint();
        break;
      case 'LinePath':
      case 'LineRelPath':
        if (gs.noCursor && !gs.cur) break; // CurrentCursorUndefined (App. K)
        if (a.EndPoint) lineTo(gs, a.EndPoint[0], a.EndPoint[1], name === 'LineRelPath');
        break;
      case 'BezierPath':
      case 'BezierRelPath':
        if (gs.noCursor && !gs.cur) break; // CurrentCursorUndefined (App. K)
        if (a.EndPoint && a.ControlPoint1 && a.ControlPoint2) {
          curveTo(gs, [...a.ControlPoint1, ...a.ControlPoint2, ...a.EndPoint], name === 'BezierRelPath');
        }
        break;
      case 'ArcPath':
        // ArcDirection: eClockWise = 0, eCounterClockWise = 1 (default counter-clockwise)
        arc(gs, a.BoundingBox ?? [0, 0, 0, 0], a.StartPoint ?? [0, 0], a.EndPoint ?? [0, 0], 'arc', num(a.ArcDirection, 1) === 0);
        break;
      case 'ChordPath':
      case 'Chord':
      case 'PiePath':
      case 'Pie':
      case 'EllipsePath':
      case 'Ellipse':
      case 'RectanglePath':
      case 'Rectangle':
      case 'RoundRectanglePath':
      case 'RoundRectangle':
        this.#figure(name, a);
        break;
      // ---------------------------------------------------------------- images (XL20 §7.5)
      case 'BeginImage':
        // an image at the cursor needs one (CurrentCursorUndefined, App. K)
        if (!a.DestinationBox && gs.noCursor && !gs.cur) {
          this.image = null;
          break;
        }
        this.#beginImage(a, e);
        break;
      case 'EndImage':
        this.#endImage(e);
        break;
      case 'BeginScan':
        this.scan = { row: this.row };
        break;
      case 'EndScan':
        this.scan = null;
        gs.path = [];
        break;
      // ------------------------------------------------------- fonts and text (XL20 §6.5, §7.4)
      case 'SetFont':
        gs.font = {
          name: a.FontName ? str(a.FontName) : gs.font?.name ?? '',
          size: num(a.CharSize, gs.font?.size ?? 0),
          symbolSet: a.SymbolSet !== undefined ? num(a.SymbolSet, 0) : gs.font?.symbolSet ?? 0,
          // a PCL 5 font selection (XL30 §2.3) replaces the name
          pcl: a.PCLSelectFont ? Uint8Array.from(a.PCLSelectFont) : null,
        };
        // PCL XL and PCL 5 share the font: PassThrough data prints in it too
        if (gs.font.pcl) this.#pass().select(gs.font.pcl, at, this.row, this.#streamAt());
        break;
      case 'SetCharAngle':
        gs.charAngle = num(a.CharAngle, 0);
        break;
      case 'SetCharScale':
        gs.charScale = a.CharScale ? [a.CharScale[0], a.CharScale[1]] : [1, 1];
        break;
      case 'SetCharShear':
        gs.charShear = a.CharShear ? [a.CharShear[0], a.CharShear[1]] : [0, 0];
        break;
      case 'SetCharBoldValue':
        gs.charBold = num(a.CharBoldValue, 0);
        break;
      case 'SetCharSubMode':
        gs.charSubMode = num(a.CharSubModeArray, 0);
        break;
      case 'SetCharAttributes':
        gs.writingMode = num(a.WritingMode, 0);
        break;
      case 'Text':
      case 'TextPath':
        if (gs.noCursor && !gs.cur) break; // CurrentCursorUndefined (App. K)
        this.#text(a, at, name === 'TextPath');
        break;
      // ------------------------------------------------------------ streams (XL20 §5.11)
      case 'ExecStream':
        this.#execStream(str(a.StreamName), at);
        break;
      default:
        break;
    }
  }

  /**
   * Builds a pen or brush source (XL20 §6.4): a color in the current color space (its palette is
   * for the pixels of images and patterns, XL20 p. 85), a raster pattern, or null.
   * @param {Record<string, *>} a Attributes.
   * @param {{offset: number, attrs: object[]}} e Operator row.
   * @param {string} nullName NullPen or NullBrush.
   * @returns {import('./state.js').Source} Source.
   */
  #source(a, e, nullName) {
    const gs = this.gs;
    if (a[nullName] !== undefined) return { kind: 'null', color: [255, 255, 255] };
    if (a.PatternSelectID !== undefined) {
      const id = num(a.PatternSelectID, 0);
      const pat = patternVersion(this.store, id, e.offset)?.value ?? null;
      if (!pat) {
        this.report('xlAttribute', `RasterPatternUndefined: pattern ${id} is not defined`, e.offset);
        return { kind: 'color', color: [0, 0, 0] };
      }
      // a JPEG block that could not be decoded leaves the pattern white there (as for images)
      if (pat.blocks.some((b) => b.jpeg === null && num(byName(b.attrs, 0xb4).CompressMode, 0) === 2)) {
        this.report('jpegDecode', `A JPEG block of raster pattern ${id} could not be decoded`, e.offset);
      }
      return { kind: 'pattern', pattern: id, color: patternColor(pat), texture: patternTexture(pat, a, gs.ctm) };
    }
    const raw = (name) => e.attrs.find((x) => byName([x], 0)[name] !== undefined);
    const scale = (v, name) => (isReal(raw(name)) ? Math.round(v * 255) : v);
    if (a.RGBColor !== undefined) {
      const c = Array.from(a.RGBColor);
      return { kind: 'color', color: [0, 1, 2].map((i) => clamp(scale(c[i] ?? 0, 'RGBColor'))) };
    }
    if (a.PrimaryArray !== undefined) {
      const c = Array.from(a.PrimaryArray);
      const depth = num(a.PrimaryDepth, 2);
      // real values from 0 to 1 are intensities, as in RGBColor (App. F)
      const unit = isReal(raw('PrimaryArray')) && c.every((x) => x <= 1);
      const max = unit || depth === 0 ? 1 : depth === 1 ? 15 : 255;
      const v = c.map((x) => clamp(Math.round((x / max) * 255)));
      return { kind: 'color', color: v.length >= 3 ? v.slice(0, 3) : [v[0], v[0], v[0]] };
    }
    if (a.GrayLevel !== undefined) {
      const g = clamp(scale(num(a.GrayLevel, 0), 'GrayLevel'));
      return { kind: 'color', color: [g, g, g] };
    }
    return { kind: 'color', color: [0, 0, 0] };
  }

  /**
   * Reports ClipModeMismatch (XL20 App. H, SetClipReplace/SetClipIntersect/SetClipRectangle
   * errors): an exterior clip region needs the even-odd clip mode. The clip is applied anyway.
   * @param {boolean} exterior ClipRegion is eExterior.
   * @param {number} at Offset of the operator.
   * @returns {void}
   */
  #checkClipMode(exterior, at) {
    if (exterior && this.gs.clipMode !== 1) this.report('xlAttribute', `ClipModeMismatch: ${XL_ERRORS.ClipModeMismatch.toLowerCase()}`, at);
  }

  /**
   * Adds a part to the clip (or replaces the path parts, keeping the page).
   * @param {ArrayLike<number>[]} polys Device polygons.
   * @param {'nonzero'|'evenodd'} rule Rule.
   * @param {boolean} exterior Keep the outside.
   * @param {boolean} replace Start from the whole page.
   * @returns {void}
   */
  #clipPart(polys, rule, exterior, replace) {
    const gs = this.gs;
    const base = replace ? { rect: gs.pageClip.slice(), parts: null } : gs.clip;
    const part = { polys: polys.map((p) => Float64Array.from(p)), rule, exterior };
    gs.clip = { rect: base.rect.slice(), parts: [...(base.parts ?? []), part] };
  }

  /**
   * Mark fields for the current clip: its rectangle and, for path clips, the shared region.
   * @returns {{clip: number[], region: ClipRegion|null}} Fields.
   */
  #clipFields() {
    const c = this.gs.clip;
    if (c.parts && !c.region) c.region = new ClipRegion(c.parts);
    return { clip: c.rect, region: c.region ?? null };
  }

  /**
   * The rasterizer paint for a texture color with the current ROP and transparency modes.
   * @param {number[]} color Texture color (a pattern's average color).
   * @param {object|null} [texture] Dot image of a raster pattern (patternTexture).
   * @param {number|null} [rop] ROP3 in place of the current one (strokes; their pattern is opaque).
   * @returns {object} Paint.
   */
  #paintOf(color, texture = null, rop = null) {
    const gs = this.gs;
    // a stroke draws the white texels of its pattern too (XL20 pp. 124-125)
    const pt = rop === null && gs.patternTx === 1;
    // solid white is a texture of white pixels only, which transparent paint leaves out
    // (XL20 pp. 126-128)
    const white = !texture && pt && color.every((c) => c === 255);
    const p = { color: color.slice(), density: white ? 0 : 1, image: null, rop: rop ?? gs.rop, st: gs.sourceTx === 1, pt };
    if (texture) Object.assign(p, { texels: texture, ref: texture.ref, axes: texture.axes, dots: texture.dots });
    return p;
  }

  /**
   * Adds a path mark.
   * @param {ArrayLike<number>[]} polys Device polygons.
   * @param {'nonzero'|'evenodd'} rule Fill rule.
   * @param {number[]|import('./state.js').Source} src Texture color, or the pen or brush (a raster
   *   pattern is tiled with its dot image).
   * @param {number} minW Thinnest feature in device dots.
   * @param {object|null} [within] A clip region the mark is also cut to (a copied clip).
   * @param {number|null} [rop] ROP3 in place of the current one (strokes).
   * @returns {void}
   */
  #pathMark(polys, rule, src, minW, within = null, rop = null) {
    if (!polys.length) return;
    const color = Array.isArray(src) ? src : src.color;
    const texture = Array.isArray(src) ? null : src.texture ?? null;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const out = [];
    for (const p of polys) {
      const f = Float64Array.from(p);
      for (let i = 0; i < f.length; i += 2) {
        if (f[i] < x0) x0 = f[i];
        if (f[i] > x1) x1 = f[i];
        if (f[i + 1] < y0) y0 = f[i + 1];
        if (f[i + 1] > y1) y1 = f[i + 1];
      }
      out.push(f);
    }
    let { clip, region } = this.#clipFields();
    if (within) {
      const r = within.rect;
      clip = [Math.max(clip[0], r[0]), Math.max(clip[1], r[1]), Math.min(clip[2], r[2]), Math.min(clip[3], r[3])];
      region = new ClipRegion([...(this.gs.clip.parts ?? []), { clip: within, exterior: false }]);
    }
    const bounds = intersectBox([x0, y0, x1, y1], clip, region);
    if (!bounds) return;
    this.marks.push({ t: 'path', polys: out, rule, paint: this.#paintOf(color, texture, rop), minW, clip, region, bounds, row: this.row, callRow: this.callRow });
  }

  /**
   * What fills, scan lines and text paint with: the brush; with a null brush the black source
   * region itself when the ROP does not use the paint, else nothing (XL20 pp. 123-125).
   * @returns {import('./state.js').Source|{kind: string, color: number[], texture: null}|null} Source.
   */
  #fillSource() {
    const gs = this.gs;
    if (gs.brush.kind !== 'null') return gs.brush;
    return usesTexture(gs.rop) ? null : { kind: 'color', color: [0, 0, 0], texture: null };
  }

  /**
   * PaintPath (XL20 §7.2): fills the current path with the brush, then strokes it with the pen.
   * @returns {void}
   */
  #paint() {
    const gs = this.gs;
    const fill = this.#fillSource();
    // characters of TextPath become page text once their path is painted
    if (gs.pathChars?.path === gs.path && (fill || gs.pen.kind !== 'null')) {
      this.#keepVisibleChars(gs.pathChars.chars);
      gs.pathChars = null;
    }
    if (this.o.textOnly) return;
    // a path that is still the copy of a clip (SetPathToClip) has exactly the clip's area with
    // either fill rule (XL20 p. 118): its box is filled, cut to the copied region
    const copy = gs.pathClip && gs.pathClip.path === gs.path && gs.pathClip.sig === pathSignature(gs.path) ? gs.pathClip.clip : null;
    if (fill && copy) {
      const r = copy.rect;
      this.#pathMark([[r[0], r[1], r[2], r[1], r[2], r[3], r[0], r[3]]], 'nonzero', fill, 1, copy);
    } else if (fill) this.#pathMark(fillPolygons(gs.path), gs.fillMode === 1 ? 'evenodd' : 'nonzero', fill, 1);
    if (gs.pen.kind !== 'null') {
      const { polys, minW } = strokePolygons(gs);
      // strokes take only ROP 0, 160, 170, 240, 250 and 255; any other is drawn as 240 (XL20 p. 125)
      const rop = [0, 160, 170, 240, 250, 255].includes(gs.rop) ? gs.rop : 240;
      this.#pathMark(polys, 'nonzero', gs.pen, minW, null, rop);
    }
  }

  /**
   * Closed figures (XL20 §7.3): the *Path forms add to the path, the painting forms are
   * NewPath + figure + PaintPath and leave the path empty.
   * @param {string} name Operator.
   * @param {Record<string, *>} a Attributes.
   * @returns {void}
   */
  #figure(name, a) {
    const gs = this.gs;
    const paints = !name.endsWith('Path');
    if (paints) gs.path = [];
    const box = a.BoundingBox ?? [0, 0, 0, 0];
    const base = name.replace(/Path$/, '');
    if (base === 'Rectangle') rectangle(gs, box);
    else if (base === 'RoundRectangle') roundRectangle(gs, box, a.EllipseDimension ?? [0, 0]);
    else if (base === 'Ellipse') ellipse(gs, box);
    else arc(gs, box, a.StartPoint ?? [0, 0], a.EndPoint ?? [0, 0], base === 'Pie' ? 'pie' : 'chord', false);
    if (paints) {
      this.#paint();
      gs.path = [];
    }
  }

  /**
   * Points of LinePath, LineRelPath, BezierPath and BezierRelPath read from the data source
   * (XL20 §7.3: NumberOfPoints values of PointType, in the byte order of OpenDataSource).
   * @param {string} name Operator.
   * @param {Record<string, *>} a Attributes.
   * @param {Uint8Array} data Data block.
   * @param {number} at Offset of the operator.
   * @returns {void}
   */
  #pointData(name, a, data, at) {
    if (this.gs.noCursor && !this.gs.cur) return; // CurrentCursorUndefined (App. K)
    const n = num(a.NumberOfPoints, 0);
    const type = num(a.PointType, 3);
    const size = type <= 1 ? 1 : 2;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const read = (i) => {
      if (i + size > data.length) return null;
      switch (type) {
        case 0: return data[i];
        case 1: return dv.getInt8(i);
        case 2: return dv.getUint16(i, this.dataLe);
        default: return dv.getInt16(i, this.dataLe);
      }
    };
    const pts = [];
    for (let i = 0; i < n; i++) {
      const x = read(i * 2 * size);
      const y = read(i * 2 * size + size);
      if (x === null || y === null) {
        this.report('truncated', `MissingData: ${name} has fewer points than NumberOfPoints`, at);
        break;
      }
      pts.push(x, y);
    }
    const gs = this.gs;
    const rel = name.endsWith('RelPath');
    if (name.startsWith('Line')) {
      for (let i = 0; i < pts.length; i += 2) lineTo(gs, pts[i], pts[i + 1], rel);
    } else {
      for (let i = 0; i + 5 < pts.length; i += 6) curveTo(gs, pts.slice(i, i + 6), rel);
    }
  }

  /**
   * BeginImage (XL20 §7.5): the image is placed with its top left corner at the cursor and
   * scaled to DestinationSize (user units), or into DestinationBox.
   * @param {Record<string, *>} a Attributes.
   * @param {{offset: number}} e Operator row.
   * @returns {void}
   */
  #beginImage(a, e) {
    const gs = this.gs;
    const f = imageFormat(a, { space: gs.colorSpace, palette: gs.palette });
    let origin = gs.cur ?? apply(gs.ctm, 0, 0);
    let size = a.DestinationSize ?? [f.width, f.height];
    if (a.DestinationBox) {
      const b = a.DestinationBox;
      origin = apply(gs.ctm, b[0], b[1]);
      size = [b[2] - b[0], b[3] - b[1]];
    }
    const sx = f.width ? size[0] / f.width : 1;
    const sy = f.height ? size[1] / f.height : 1;
    const m = gs.ctm;
    this.image = {
      f, px: newPixels(f), st: {}, row: this.row, at: e.offset,
      matrix: [m[0] * sx, m[1] * sx, m[2] * sy, m[3] * sy, origin[0], origin[1]],
    };
  }

  /**
   * ReadImage (XL20 §7.5; XL21 §3): decodes one block of rows.
   * @param {Record<string, *>} a Attributes.
   * @param {Uint8Array} data Block data.
   * @param {{dataOffset?: number, offset: number}|null} e Data row.
   * @returns {void}
   */
  #readImage(a, data, e) {
    const im = this.image;
    if (!im || this.o.textOnly) return;
    let jpeg = null;
    if (num(a.CompressMode, 0) === 2) {
      jpeg = e ? this.o.jpeg?.get(e.jpegKey ?? e.dataOffset ?? e.offset) ?? null : null;
      if (!jpeg) this.report('jpegDecode', 'A JPEG image block could not be decoded', e?.offset ?? im.at);
    }
    const r = decodeBlock(im.f, a, data, im.px, im.st, jpeg);
    // the rows that were complete are kept where their block places them (FR-061)
    for (const pr of blockProblems(im.f, a, r, 'image', num(a.CompressMode, 0) === 2 && !jpeg)) {
      this.report(pr.code, pr.message, (pr.data ? e?.dataOffset : null) ?? e?.offset ?? im.at);
    }
  }

  /**
   * EndImage: the image becomes a `raster` mark (upright or quarter-turned matrix) or an `image`
   * mark (any other matrix). Lines that no block gave are reported.
   * @param {{offset: number}} [e] EndImage row (none when the page ends inside the image).
   * @returns {void}
   */
  #endImage(e) {
    const im = this.image;
    this.image = null;
    if (!im || this.o.textOnly || !im.f.width || !im.f.height) return;
    const missing = coverageProblem(im.f, im.st, 'image');
    if (missing) this.report(missing.code, missing.message, e?.offset ?? im.at);
    const f = im.f;
    const brush = this.gs.brush;
    // with a null brush a ROP using the paint leaves the image without effect (XL20 p. 125)
    // (the source data keeps its inspector preview)
    if (brush.kind === 'null' && usesTexture(this.gs.rop)) {
      this.hidden.push({ width: f.width, height: f.height, kind: f.kind, stride: f.stride, data: im.px, palette: f.outPalette, row: im.row });
      return;
    }
    const paint = brush.kind === 'null' ? this.#paintOf([0, 0, 0]) : this.#paintOf(brush.color, brush.texture ?? null);
    this.#placePixels(im.matrix, { width: f.width, height: f.height, kind: f.kind, stride: f.stride, data: im.px, palette: f.outPalette }, paint, im.row);
  }

  /**
   * Adds pixels under a matrix: a `raster` mark when the matrix keeps them upright or turns them
   * by quarter turns, an `image` mark otherwise; nothing if they are outside the clip.
   * @param {number[]} matrix Source pixel (column, row) → device dots.
   * @param {{width: number, height: number, kind: string, stride: number, data: Uint8Array, palette: number[][]|null}} pix
   *   Pixels.
   * @param {object} paint Paint.
   * @param {number} row Command row.
   * @returns {void}
   */
  #placePixels(matrix, pix, paint, row) {
    const [a, b, c, d, x, y] = matrix;
    const { clip, region } = this.#clipFields();
    const base = { ...pix, paint, clip, region, row, callRow: this.callRow };
    const pts = [[0, 0], [pix.width, 0], [pix.width, pix.height], [0, pix.height]].map(([u, v]) => apply(matrix, u, v));
    const box = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    const bounds = intersectBox(box, clip, region);
    if (!bounds) {
      this.hidden.push({ ...pix, row });
      return;
    }
    const eps = 1e-9;
    let q = -1;
    let fx = 0;
    let fy = 0;
    if (Math.abs(b) < eps && Math.abs(c) < eps && a > 0 && d > 0) [q, fx, fy] = [0, a, d];
    else if (Math.abs(a) < eps && Math.abs(d) < eps && b < 0 && c > 0) [q, fx, fy] = [1, -b, c];
    else if (Math.abs(b) < eps && Math.abs(c) < eps && a < 0 && d < 0) [q, fx, fy] = [2, -a, -d];
    else if (Math.abs(a) < eps && Math.abs(d) < eps && b > 0 && c < 0) [q, fx, fy] = [3, b, -c];
    if (q >= 0) this.marks.push({ t: 'raster', x, y, q, fx, fy, ...base });
    else if (invert(matrix)) this.marks.push({ t: 'image', matrix, bounds, ...base });
  }


  /**
   * ScanLineRel (XL20 §7.7): one-user-unit-high spans filled with the brush. Every scan line
   * starts with the type of XStart/YStart (eSInt16), the start point, the number of x pairs
   * (uint16) and their type (eUByte or eUInt16); the first pair is relative to XStart, every
   * further pair to the end of the previous span (source: 'oracle' for the pair semantics).
   * @param {Record<string, *>} a Attributes.
   * @param {Uint8Array} data Data block.
   * @returns {void}
   */
  #scanLines(a, data) {
    const gs = this.gs;
    // outside BeginScan … EndScan the operator is ignored (reported by the index)
    const fill = this.#fillSource();
    if (this.o.textOnly || !fill || !this.scan) return;
    // malformed or cut-off data ends the lines (reported by the index)
    const { lines } = decodeScanLines(data, num(a.NumberOfScanLines, 1), this.dataLe);
    const polys = [];
    for (const { x, y, pairs } of lines) {
      let ref = x;
      for (let i = 0; i < pairs.length; i += 2) {
        const sa = ref + pairs[i];
        const sb = ref + pairs[i + 1];
        ref = sb;
        if (sb <= sa) continue;
        const poly = [];
        for (const [px, py] of [[sa, y], [sb, y], [sb, y + 1], [sa, y + 1]]) poly.push(...apply(gs.ctm, px, py));
        polys.push(poly);
      }
    }
    this.#pathMark(polys, 'nonzero', fill, 1);
  }

  /**
   * The font a SetFont name stands for at an offset: a downloaded font (bitmap or TrueType) or a
   * printer-resident font drawn with its substitute (research X10).
   * @param {string} name Font name.
   * @param {number} at Offset.
   * @returns {{kind: 'bitmap'|'truetype'|'resident', header?: object, tt?: XlTrueType,
   *   ttf?: object, resident?: object, name: string}|null} Font, or null if nothing can draw it.
   */
  #font(name, at) {
    const v = this.store.get('xlfont', name, at);
    if (v) {
      return downloadedFont(v, name);
    }
    const resident = residentFont(name);
    // a font the user added for this name draws it instead of the substitute
    const user = xlUserFont(this.o.userFonts, name);
    if (user) return { kind: 'resident', resident, ttf: user.ttf, name, user: true };
    const ttf = substituteFont(resident.file);
    if (!ttf) {
      this.report('fontSubstituted', `The printer font ${resident.name} cannot be drawn: its substitute ${substituteLabel(resident.file)} is not loaded`, at);
      return null;
    }
    return { kind: 'resident', resident, ttf, name };
  }

  /**
   * A downloaded character.
   * @param {string} font Font name.
   * @param {number} code Character code.
   * @param {number} at Offset.
   * @returns {object|null} Parsed character.
   */
  #char(font, code, at) {
    const v = this.store.get('xlchar', charKey(font, code), at);
    if (!v) return null;
    let c = CHARS.get(v);
    if (c === undefined) {
      c = parseChar(v.data);
      CHARS.set(v, c);
    }
    return c;
  }

  /**
   * Text and TextPath (XL20 §7.4): draws (or adds to the path) the characters of TextData at the
   * cursor with the brush. Each character advances the cursor by XSpacingData/YSpacingData (user
   * units) or, without them, by the glyph's advance width through the character matrix. The
   * character matrix is CharSize (TrueType; bitmap fonts keep their resolution), CharScale,
   * CharShear and CharAngle, applied in this order in user space. XL20 pp. 94 and 96 give no
   * directions; by the reference renderer (source: 'oracle', research X5) a positive angle turns
   * the characters counterclockwise like SetPageRotation, a positive horizontal shear leans them
   * to the right like italics, and a positive vertical shear lifts their right side.
   * Vertical text is recorded only.
   * @param {Record<string, *>} a Attributes.
   * @param {number} at Offset.
   * @param {boolean} toPath TextPath.
   * @returns {void}
   */
  #text(a, at, toPath) {
    const gs = this.gs;
    const codes = a.TextData ? Array.from(a.TextData) : [];
    if (!codes.length) return;
    if (!gs.font) {
      this.report('xlSequence', 'NoCurrentFont: Text without SetFont', at);
      return;
    }
    if (gs.font.pcl) {
      this.#pclText(codes, a, at, toPath);
      return;
    }
    const font = this.#font(gs.font.name, at);
    if (!font) return;
    // the cursor moves only by XSpacingData and YSpacingData, an omitted one by 0 (XL20 pp. 197,
    // 199); each has one value per character
    const xs = a.XSpacingData ? Array.from(a.XSpacingData) : null;
    const ys = a.YSpacingData ? Array.from(a.YSpacingData) : null;
    for (const [name, arr] of [['XSpacingData', xs], ['YSpacingData', ys]]) {
      if (arr && arr.length !== codes.length) this.report('xlAttribute', `IllegalArraySize: ${name} has ${arr.length} value(s) for ${codes.length} character(s)`, at);
    }
    // CharAngle and CharShear apply to outline fonts only (XL20 pp. 94, 96): bitmap characters
    // stay upright and unsheared
    const bitmap = font.kind === 'bitmap';
    let scale = gs.charScale;
    // bitmap characters cannot be scaled (XL20 p. 196, App. K BadFontData): they are drawn unscaled
    if (font.kind === 'bitmap' && (scale[0] !== 1 || scale[1] !== 1)) {
      this.report('invalidData', `BadFontData: CharScale ${scale[0]}, ${scale[1]} with the bitmap font ${font.name.trim()}`, at);
      scale = [1, 1];
    }
    let m = [scale[0], 0, 0, scale[1], 0, 0];
    if (!bitmap) {
      // the user space has y down: negative factors shear towards the top
      m = multiply(m, [1, -gs.charShear[1], -gs.charShear[0], 1, 0, 0]);
      m = multiply(m, rotation(gs.charAngle));
    }
    const lin = [gs.ctm[0], gs.ctm[1], gs.ctm[2], gs.ctm[3], 0, 0];
    const charDev = multiply(m, lin); // user character space → device (linear)
    let p = gs.cur ?? apply(gs.ctm, 0, 0);
    const polys = [];
    // the characters are the source: a null brush leaves them out only with a ROP that uses the
    // paint (XL20 pp. 123-125); a raster pattern brush stays a pattern under their black pixels
    const brush = this.#fillSource();
    const paint = brush && !this.o.textOnly ? { ...this.#paintOf(brush.color, brush.texture ?? null), st: true } : null;
    const firstChar = this.chars.length;
    let table = null;
    if (font.kind === 'resident') {
      const ss = gs.font.symbolSet || 629;
      table = ss === 590 ? null : unicodeTable(ss) ?? unicodeTable(629);
    }
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      let advance = null; // device vector
      if (font.kind === 'bitmap') {
        const c = this.#char(font.name, code, at);
        if (!c || c.kind !== 'bitmap') this.report('xlAttribute', `UndefinedCharacter: code ${code} is not in font ${font.name.trim()}`, at);
        else {
          // one glyph dot = 1/resolution inch, oriented with the character matrix
          const gx = this.dpi / font.header.resolutionX / Math.max(1e-9, Math.hypot(lin[0], lin[1]));
          const gy = this.dpi / font.header.resolution / Math.max(1e-9, Math.hypot(lin[2], lin[3]));
          const gm = multiply([gx, 0, 0, gy, c.left * gx, -c.top * gy], charDev);
          if (paint && !toPath && c.width && c.height) {
            this.#placePixels([gm[0], gm[1], gm[2], gm[3], gm[4] + p[0], gm[5] + p[1]],
              { width: c.width, height: c.height, kind: 'bits', stride: c.stride, data: c.bits, palette: GLYPH_PALETTE }, paint, this.row);
          }
          advance = applyVector(gm, c.width + Math.max(0, c.left), 0);
          this.#noteChar(font, code, p, advance, gm, c.width, c.height, null);
        }
      } else {
        let ttf = null;
        let gid;
        let adv = null;
        if (font.kind === 'truetype') {
          const c = this.#char(font.name, code, at);
          if (!c || c.kind !== 'truetype') {
            this.report('xlAttribute', `UndefinedCharacter: code ${code} is not in font ${font.name.trim()}`, at);
          } else {
            font.tt.sync(at);
            ttf = font.tt.ttf;
            gid = c.gid;
            adv = c.advance;
          }
        } else {
          ttf = font.ttf;
          const cp = table ? table[code] ?? code : code;
          gid = ttf.glyphIndex(cp);
        }
        // a character that is missing still moves the cursor by its spacing values
        if (ttf) {
          const k = (gs.font.size || 0) / (ttf.unitsPerEm || 2048);
          const fm = multiply([k, 0, 0, -k, 0, 0], charDev); // font units (y up) → device
          if (!this.o.textOnly) {
            for (const poly of outlinePolygons(ttf.outline(gid), 1, 1)) {
              const out = new Array(poly.length);
              for (let j = 0; j < poly.length; j += 2) {
                out[j] = fm[0] * poly[j] + fm[2] * poly[j + 1] + p[0];
                out[j + 1] = fm[1] * poly[j] + fm[3] * poly[j + 1] + p[1];
              }
              polys.push(out);
            }
          }
          advance = applyVector(fm, adv ?? ttf.advance(gid), 0);
          this.#noteChar(font, code, p, advance, fm, adv ?? ttf.advance(gid), ttf.ascender, ttf, gid);
        }
      }
      const v = applyVector(gs.ctm, xs?.[i] ?? 0, ys?.[i] ?? 0);
      p = [p[0] + v[0], p[1] + v[1]];
    }
    gs.cur = p;
    // the characters are text of the page only where they are painted (FR-070): TextPath keeps
    // them with the path until it is painted, Text needs a brush and a place inside the clip
    const chars = this.chars.splice(firstChar);
    if (toPath) {
      const held = gs.pathChars?.path === gs.path ? gs.pathChars.chars : [];
      gs.pathChars = { path: gs.path, chars: [...held, ...chars] };
    } else if (brush) this.#keepVisibleChars(chars);
    if (!polys.length) return;
    // pseudo-bold (XL20 SetCharBoldValue): the outlines grow by bold value × character height
    // (user units), half inside and half outside, drawn as a round-joined stroke of the outline;
    // outlines taken into the path are not emboldened (XL20 p. 199)
    if (gs.charBold > 0 && gs.font.size > 0 && !toPath) {
      const path = polys.map((pts) => ({ pts, closed: true }));
      const stroke = strokePolygons({ ...gs, ctm: [1, 0, 0, 1, 0, 0], path, penWidth: gs.charBold * gs.font.size * meanScale(gs.ctm), cap: 1, join: 1, dash: null });
      // the strokes turn the way of the outlines (a mirroring matrix changes it): opposite ones
      // would cancel out in the fill
      const area = polys.reduce((sum, pts) => sum + signedArea(pts), 0);
      const turn = stroke.polys.reduce((sum, pts) => sum + signedArea(pts), 0);
      polys.push(...(area * turn < 0 ? stroke.polys.map((pts) => reversed(pts)) : stroke.polys));
    }
    if (toPath) {
      for (const poly of polys) gs.path.push({ pts: poly, closed: true });
    } else if (brush) this.#pathMark(polys, 'nonzero', brush, 1);
  }

  /**
   * Text in a PCL 5 font selected with PCLSelectFont (XL30 §2.3): the PCL 5 interpreter of the
   * page's passthrough draws each character at the PCL XL cursor, so the font is shared with
   * later PassThrough data. Characters advance by XSpacingData/YSpacingData when given, else as
   * PCL 5 moves its cursor. TextPath cannot take PCL 5 glyphs into the path; the text is drawn.
   * @param {number[]} codes Character codes.
   * @param {Record<string, *>} a Attributes.
   * @param {number} at Offset.
   * @param {boolean} toPath TextPath.
   * @returns {void}
   */
  #pclText(codes, a, at, toPath) {
    const gs = this.gs;
    if (toPath) this.report('xlFeatureIgnored', 'TextPath with a PCL 5 font draws the text instead of adding it to the path', at);
    // the characters are XL text: drawn with the brush (or the source alone, see #fillSource),
    // the ROP and the clip of the XL graphics state, and they move the cursor only by
    // XSpacingData and YSpacingData, an omitted one by 0 (XL20 p. 197, XL30 §2.3)
    // with nothing to draw (a null brush and a ROP using it) the text still moves the cursor
    const fill = this.#fillSource();
    const xs = a.XSpacingData ? Array.from(a.XSpacingData) : null;
    const ys = a.YSpacingData ? Array.from(a.YSpacingData) : null;
    const pt = this.#pass();
    const print = () => pt.text(gs.font.pcl, codes, gs.cur ?? null, (i, p) => {
      const v = applyVector(gs.ctm, xs?.[i] ?? 0, ys?.[i] ?? 0);
      return [p[0] + v[0], p[1] + v[1]];
    }, Math.floor(at), this.row, this.#streamAt());
    if (!this.marked && this.page.passPages) {
      // text that does not mark the page (see #firstMark): whole-job passthrough goes on
      gs.cur = pt.unmarked(print).cursor;
      return;
    }
    pt.wholeJob = false;
    const r = print();
    const { clip, region } = this.#clipFields();
    const paint = fill ? { ...this.#paintOf(fill.color, fill.texture ?? null), st: true } : null;
    for (const m of fill ? r.marks : []) {
      if (this.depth) m.callRow = this.callRow;
      if (!intersectBox(markBounds(m), clip, region)) continue;
      if (m.t === 'glyph') m.paint = paint;
      this.marks.push(Object.assign(m, { clip, region }));
    }
    gs.cur = r.cursor;
    const before = this.chars.length;
    this.#passChars();
    const chars = this.chars.splice(before);
    if (fill) this.#keepVisibleChars(chars);
  }

  /**
   * Takes the characters the passthrough interpreter printed since the last call into the page
   * text (text-only mode), in drawing order. Their layout values, along and across the PCL
   * baseline, become device dots like those of PCL XL characters.
   * @returns {void}
   */
  #passChars() {
    this.takePassChars();
  }

  /**
   * Takes the passthrough interpreter's new characters into the page text (see #passChars).
   * @returns {void}
   */
  takePassChars() {
    const pt = this.passthrough;
    if (!pt || !this.o.textOnly) return;
    const chars = pt.chars;
    const fonts = pt.interp.textFonts;
    // the logical page positions keep the order of rotated text; the device boxes highlight it
    const k = pt.interp.k;
    for (let i = this.passCharCount; i < chars.length; i++) {
      const c = chars[i];
      const info = fonts[c.f];
      let f = this.textFonts.indexOf(info);
      if (f < 0) f = this.textFonts.push(info) - 1;
      this.chars.push({ f, code: c.code, lx: c.lx * k, ly: c.ly * k, adv: c.adv * k, h: Math.max(1, c.h * k), box: c.box, row: this.row });
    }
    this.passCharCount = chars.length;
  }

  /**
   * Records a printed character for text search (research X11). The font's text info says how
   * its codes map to Unicode: through the symbol set (the font header's for downloaded fonts,
   * SetFont's for printer fonts), through the cmap of a TrueType font's GT segment (code →
   * glyph → Unicode), or not at all (glyph IDs only: the font is named as not searchable).
   * @param {{name: string, kind: string}} font Font.
   * @param {number} code Character code.
   * @param {number[]} p Device origin.
   * @param {number[]} advance Advance vector (device).
   * @param {number[]} m Glyph matrix (glyph units → device dots from the origin).
   * @param {number} w Width in glyph units.
   * @param {number} h Height in glyph units (along the glyph's y axis).
   * @param {object|null} ttf TrueType font of the glyph (cmap lookup).
   * @param {number} [gid] Glyph index.
   * @returns {void}
   */
  #noteChar(font, code, p, advance, m, w, h, ttf, gid) {
    // (the matrix of a bitmap character moves it to its place at the baseline)
    const q = [[0, 0], [w, 0], [w, h], [0, h]].map(([u, v]) => apply(m, u, v)).map(([x, y]) => [x + p[0], y + p[1]]);
    const box = [Math.min(...q.map((x) => x[0])), Math.min(...q.map((x) => x[1])), Math.max(...q.map((x) => x[0])), Math.max(...q.map((x) => x[1]))];
    const f = this.#textFont(font);
    const info = this.textFonts[f];
    if (info.cmap && ttf && code < info.unicode.length && info.unicode[code] === 0xffff) info.unicode[code] = ttf.unicodeOfGlyph(gid) ?? 0xffff;
    // layout along and across the baseline in device dots (the text-run builder compares
    // positions as on a horizontal line): the baseline runs along the advance, or along the
    // glyph's x axis for a character without one
    const adv = Math.hypot(advance[0], advance[1]);
    const ux = adv ? advance[0] / adv : m[0] / (Math.hypot(m[0], m[1]) || 1);
    const uy = adv ? advance[1] / adv : m[1] / (Math.hypot(m[0], m[1]) || 1);
    const em = Math.hypot(m[2], m[3]) * h;
    const lx = p[0] * ux + p[1] * uy;
    const ly = p[1] * ux - p[0] * uy;
    this.chars.push({ f, code, lx, ly, adv, h: Math.max(1, em), box, font: font.name, kind: font.kind, row: this.row });
  }

  /**
   * Adds characters to the page text whose box is inside the clip, unless the ROP leaves the page unchanged.
   * @param {object[]} chars Characters noted by #noteChar.
   * @returns {void}
   */
  #keepVisibleChars(chars) {
    // ROP 170 (D) leaves the page as it is: the text is not seen (XL20 App. M)
    if (!chars.length || this.gs.rop === 0xaa) return;
    const { clip, region } = this.#clipFields();
    for (const c of chars) {
      const b = c.box;
      if (intersectBox([b[0] - 1, b[1] - 1, b[2] + 1, b[3] + 1], clip, region)) this.chars.push(c);
    }
  }

  /**
   * The text info of the current font (index into textFonts), made on first use.
   * @param {{name: string, kind: string, header?: object, tt?: object}} font Font.
   * @returns {number} Index.
   */
  #textFont(font) {
    const name = font.name.trim() || 'PCL XL font';
    const ss = font.kind === 'resident' ? this.gs.font.symbolSet || 629 : font.header?.symbolSet ?? 0;
    const key = `${name}\u0000${ss}`;
    let f = this.textFontIndex.get(key);
    if (f !== undefined) return f;
    // the same name with another symbol set is another text font
    const taken = this.textFonts.some((x) => x.name === name);
    f = this.textFonts.length;
    this.textFonts.push(textInfo(font, taken ? `${name} (${ss})` : name, ss));
    this.textFontIndex.set(key, f);
    return f;
  }

  /**
   * The page's PCL 5 interpreter for passthrough data and PCL fonts. It starts from the PCL state
   * the session's earlier pages left (XL30 §2.2.2) and, for a later page of a page split by
   * whole-job passthrough, passes over the ejects before it.
   * @returns {Passthrough} Passthrough.
   */
  #pass() {
    const p = this.page;
    this.passthrough ??= new Passthrough({
      store: this.store, page: p, deviceDpi: this.dpi, textOnly: this.o.textOnly,
      state: p.passState ? structuredClone(p.passState) : undefined, skipEjects: p.passPages ? p.passPage : 0,
    });
    return this.passthrough;
  }

  /**
   * Offset of the page's ExecStream while a stream runs.
   * @returns {number|null} Offset, or null outside a stream.
   */
  #streamAt() {
    return this.depth ? this.streamBase : null;
  }

  /**
   * The page is marked: whole-job passthrough ends (XL30 §2.2.1.2.1). Its marks and characters
   * are kept apart, since a page split by it shows only the part between its ejects.
   * @returns {void}
   */
  endWholeJob() {
    this.marked = true;
    const pt = this.passthrough;
    if (!pt || !this.page.passPages) return;
    this.closePass();
    this.wholeMarks = pt.interp.marks.splice(0);
    this.takePassChars();
    this.wholeChars = this.chars.length;
  }

  /**
   * Ends an open run of PassThrough blocks and takes the marks of a command it completes.
   * @returns {void}
   */
  closePass() {
    const pt = this.passthrough;
    if (!pt?.open) return;
    this.#takeMarks(pt.close());
  }

  /**
   * Traces new marks of PassThrough data in a stream to its ExecStream, and takes them into the
   * page, except those of whole-job passthrough, which endWholeJob() takes.
   * @param {object[]} marks New marks.
   * @returns {void}
   */
  #takeMarks(marks) {
    if (this.passCall >= 0) for (const m of marks) m.callRow = this.passCall;
    if (this.passthrough.wholeJob) return;
    for (const m of marks) this.marks.push(m);
    this.#passChars();
  }

  /**
   * PassThrough (XL30 §2.2): draws the PCL 5 data on this page (research X12). The PCL 5 marks
   * are traced to the PassThrough operator.
   * @param {Uint8Array} data PCL 5 bytes.
   * @param {number} offset Job offset of the bytes.
   * @returns {void}
   */
  #passThrough(data, offset) {
    if (!data.length) return;
    const pt = this.#pass();
    // without a valid PCL XL cursor the data starts at the top of the text area (XL30 §2.2.2)
    const cur = this.gs.cur ?? null;
    // whole-job passthrough before the page's first mark (XL30 §2.2.1.2.1): its marks are
    // taken by endWholeJob(); later data is a snippet drawn in place
    pt.wholeJob = !this.marked && !!this.page.passPages;
    this.passCall = this.depth ? this.callRow : -1;
    this.#takeMarks(pt.run(data, offset, this.row, cur, this.#streamAt()));
  }

  /**
   * ExecStream (XL20 §5.11): runs a stored stream's operators in place. The marks drawn by the
   * stream are traced to the ExecStream row.
   * @param {string} name Stream name.
   * @param {number} at Offset of ExecStream.
   * @returns {void}
   */
  #execStream(name, at) {
    const s = this.store.get('xlstream', name, at);
    if (!s) {
      this.report('xlAttribute', `StreamUndefined: ${name}`, at);
      return;
    }
    if (this.streams.includes(name)) {
      this.report('streamRecursion', `StreamNestingFull: stream ${name} executes itself`, at);
      return;
    }
    if (this.depth >= MAX_STREAM_DEPTH) {
      this.report('streamRecursion', `ExecStream nests deeper than ${MAX_STREAM_DEPTH} streams (${name})`, at);
      return;
    }
    const events = streamEvents(s);
    const keep = [this.callRow, this.row];
    if (!this.depth) {
      this.callRow = this.row;
      this.streamBase = at;
      this.streamSeq = 0;
    }
    this.depth++;
    this.streams.push(name);
    this.flush();
    for (const e of events) {
      // marks point to the operator inside the stream (its row from the index) and to the call;
      // resources are looked up as they are at this point of the stream
      this.row = s.rows?.get(e.offset) ?? this.callRow;
      const data = e.dataOffset === undefined ? null : { dataOffset: this.streamBase, jpegKey: streamJpegKey(s, e) };
      this.event({ ...e, offset: streamOffset(this.streamBase, ++this.streamSeq), ...data });
    }
    this.flush();
    this.streams.pop();
    this.depth--;
    [this.callRow, this.row] = keep;
  }
}

/**
 * The decoded pixels of a stored raster pattern (XL20 §7.6).
 * @param {{begin: object[], color: {space: number, palette: Uint8Array|null}, blocks: {attrs: object[], data: Uint8Array|null}[]}} pat
 *   Pattern definition from the index.
 * @returns {{f: import('./images.js').ImageFormat, px: Uint8Array}} Format and pixels.
 */
export function patternPixels(pat) {
  const f = imageFormat(byName(pat.begin, 0xb3), pat.color);
  const px = newPixels(f);
  const st = {};
  for (const b of pat.blocks) decodeBlock(f, byName(b.attrs, 0xb4), b.data ?? new Uint8Array(0), px, st, b.jpeg ?? null);
  return { f, px };
}

/**
 * Whether a pattern still waits for a JPEG block to be decoded (nothing made without it is kept).
 * @param {{blocks: {attrs: object[], jpeg?: *}[]}} pat Pattern definition.
 * @returns {boolean} True while a JPEG block is undecoded.
 */
function jpegPending(pat) {
  return pat.blocks.some((b) => b.jpeg === undefined && num(byName(b.attrs, 0xb4).CompressMode, 0) === 2);
}

/**
 * The dot image a raster pattern is tiled with (XL20 §7.6, p. 87): its pixel colors, the device
 * position of PatternOrigin and the device vectors of one pattern pixel along its rows and
 * columns, from the page coordinates when the pattern is selected and its destination size
 * (NewDestinationSize of the selection, else DestinationSize of BeginRastPattern, else one user
 * unit per pixel).
 * @param {{begin: object[], color: object, blocks: object[]}} pat Pattern definition.
 * @param {Record<string, *>} a SetBrushSource or SetPenSource attributes.
 * @param {number[]} ctm Current transformation matrix.
 * @returns {{rgb: Uint8Array, width: number, height: number, ref: number[], axes: number[], dots: number}|null}
 *   Texture, or null for an empty pattern.
 */
export function patternTexture(pat, a, ctm) {
  let t = PATTERN_TEXELS.get(pat);
  if (!t) {
    const { f, px } = patternPixels(pat);
    t = { rgb: pixelColors(f, px), width: f.width, height: f.height };
    if (!jpegPending(pat)) PATTERN_TEXELS.set(pat, t);
  }
  if (!t.width || !t.height) return null;
  const begin = byName(pat.begin, 0xb3);
  const dest = a.NewDestinationSize ?? begin.DestinationSize ?? [t.width, t.height];
  const sx = num(dest[0], t.width) / t.width;
  const sy = num(dest[1], t.height) / t.height;
  const origin = a.PatternOrigin ?? [0, 0];
  const axes = [ctm[0] * sx, ctm[1] * sx, ctm[2] * sy, ctm[3] * sy];
  if (!(Math.abs(axes[0] * axes[3] - axes[1] * axes[2]) > 1e-9)) return null;
  return {
    rgb: t.rgb, width: t.width, height: t.height,
    ref: apply(ctm, num(origin[0], 0), num(origin[1], 0)), axes,
    dots: Math.sqrt(Math.abs(axes[0] * axes[3] - axes[1] * axes[2])),
  };
}

/**
 * Average color of a stored raster pattern (patterns are drawn as their average color, as PCL 5
 * patterns, research R7 of feature 001).
 * @param {{begin: object[], color: {space: number, palette: Uint8Array|null}, blocks: {attrs: object[], data: Uint8Array|null}[]}} pat
 *   Pattern definition from the index.
 * @returns {number[]} RGB.
 */
export function patternColor(pat) {
  let c = PATTERN_COLORS.get(pat);
  if (c) return c;
  const { f, px } = patternPixels(pat);
  c = averageColor(f, px);
  // a JPEG block is decoded before the page is drawn: keep no color made without it
  if (!jpegPending(pat)) PATTERN_COLORS.set(pat, c);
  return c;
}

/**
 * Outlines of the area of a clip (SetPathToClip, XL20 p. 118): the interior path clips cut to the
 * clip rectangle, or the rectangle itself, and the exterior clips as holes. The outside of a
 * copied clip that has holes itself gives islands inside its hole.
 * @param {{rect: number[], parts: object[]|null}} clip Clip.
 * @returns {{outer: number[][], holes: number[][]}} Polygons; none for an empty clip.
 */
function clipOutlines(clip) {
  const r = clip.rect;
  if (!(r[2] > r[0] && r[3] > r[1])) return { outer: [], holes: [] };
  const parts = clip.parts ?? [];
  const cut = (polys) => polys.map((poly) => clipToRect(poly, r)).filter((pts) => pts.length >= 6);
  const interiors = parts.filter((p) => !p.exterior).map((p) => cut(p.polys ?? []));
  // several interior clips intersect: convex single polygons are cut to one another, so the
  // path is the overlap and not the union of the clips
  let outer = interiors.flat();
  if (!interiors.length) outer = [[r[0], r[1], r[2], r[1], r[2], r[3], r[0], r[3]]];
  else if (interiors.some((polys) => !polys.length)) outer = [];
  else if (interiors.length > 1 && interiors.every((polys) => polys.length === 1 && convex(polys[0]))) {
    let common = interiors[0][0];
    for (const [poly] of interiors.slice(1)) common = common.length ? clipToConvex(common, poly) : common;
    outer = common.length >= 6 ? [common] : [];
  }
  if (!outer.length) return { outer, holes: [] };
  const holes = [];
  for (const p of parts) {
    if (!p.exterior) continue;
    const copy = p.clip ? clipOutlines(p.clip) : { outer: p.polys ?? [], holes: [] };
    holes.push(...cut(copy.outer));
    outer.push(...cut(copy.holes));
  }
  return { outer, holes };
}

/**
 * Clamps to a byte.
 * @param {number} v Value.
 * @returns {number} 0–255.
 */
function clamp(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/**
 * Intersects a box with the clip rectangle and the clip region's bounds.
 * @param {number[]} b Box.
 * @param {number[]} clip Clip rectangle.
 * @param {ClipRegion|null} region Clip region.
 * @returns {number[]|null} Intersection, or null if empty.
 */
function intersectBox(b, clip, region) {
  let r = [Math.max(b[0], clip[0]), Math.max(b[1], clip[1]), Math.min(b[2], clip[2]), Math.min(b[3], clip[3])];
  if (region) {
    const rb = region.bounds();
    r = [Math.max(r[0], rb[0]), Math.max(r[1], rb[1]), Math.min(r[2], rb[2]), Math.min(r[3], rb[3])];
  }
  return r[2] > r[0] && r[3] > r[1] ? r : null;
}

/**
 * A font downloaded to PCL XL, read once per definition.
 * @param {{header: Uint8Array, chars?: object[]}} v Stored font.
 * @param {string} name Font name.
 * @returns {{kind: 'bitmap'|'truetype', header: object, tt?: XlTrueType, name: string}} Font.
 */
function downloadedFont(v, name) {
  let f = FONTS.get(v);
  if (!f) {
    const header = parseFontHeader(v.header);
    f = header.bitmap ? { kind: 'bitmap', header, name } : { kind: 'truetype', header, tt: new XlTrueType(header, v.chars ?? []), name };
    FONTS.set(v, f);
  }
  return f;
}

/**
 * How the codes of a font map to Unicode: through its symbol set, through the cmap of its GT
 * segment (filled as its characters are printed), or not at all (glyph IDs only).
 * @param {{kind: string, tt?: XlTrueType}} font Font.
 * @param {string} name Name shown.
 * @param {number} ss Symbol set.
 * @returns {{name: string, symbolSet: number|null, unicode: Uint16Array|null, cmap: boolean, unmappable: boolean}}
 *   Text info.
 */
function textInfo(font, name, ss) {
  let unicode = ss === UNICODE_SET ? null : unicodeTable(ss);
  let cmap = false;
  if (ss === UNICODE_SET) {
    unicode = new Uint16Array(0x10000);
    for (let c = 0; c < unicode.length; c++) unicode[c] = c;
  } else if (!unicode && font.kind === 'resident') unicode = unicodeTable(629);
  else if (!unicode && font.kind === 'truetype' && font.tt.ttf.hasTextCmap) {
    unicode = new Uint16Array(0x10000).fill(0xffff);
    cmap = true;
  }
  return { name, symbolSet: unicode && !cmap ? ss : null, unicode, cmap, unmappable: !unicode };
}

/**
 * The text infos of the PCL XL fonts of a job, known without reading its pages: the downloaded
 * fonts and the printer fonts selected by name, named as in the page texts.
 * @param {object} ix Job index.
 * @returns {object[]} Text infos (see textInfo()).
 */
export function xlTextFonts(ix) {
  const out = ix.store.list('xlfont').map(({ id, version }) => {
    const font = downloadedFont(version.value, id);
    return textInfo(font, String(id).trim() || 'PCL XL font', font.header.symbolSet ?? 0);
  });
  for (const [id, r] of ix.xlFontRequests ?? []) {
    const name = String(id).trim() || 'PCL XL font';
    [...r.symbolSets].forEach((ss, i) => out.push(textInfo({ kind: 'resident' }, i ? `${name} (${ss})` : name, ss)));
  }
  return out;
}

/**
 * Interprets one PCL XL page.
 * @param {Uint8Array} bytes The page's bytes (BeginPage … EndPage).
 * @param {object} page Page entry.
 * @param {{store: object, deviceDpi: number, firstRow: number, rowAt?: (offset: number) => number, textOnly?: boolean, jpeg?: Map<number, object>, userFonts?: object[]}} o
 *   Options.
 * @returns {XlInterpreter} Interpreter after the page (marks, chars, diagnostics).
 */
export function interpretXlPage(bytes, page, o) {
  // a page split by whole-job passthrough is drawn with the PCL XL page's own paper
  const xlPage = page.passBase ? { ...page, ...page.passBase } : page;
  const it = new XlInterpreter({ store: o.store, page: xlPage, deviceDpi: o.deviceDpi, textOnly: o.textOnly, jpeg: o.jpeg, userFonts: o.userFonts });
  it.run(scanAll(bytes, page.start, { littleEndian: page.xl?.littleEndian ?? true }), o.firstRow, o.rowAt);
  it.closePass();
  if (page.passPages) {
    // the PCL 5 page this entry shows; the PCL XL marks and snippets (all after the whole-job
    // passthrough) belong to the last page only
    if (!it.marked) it.endWholeJob();
    const last = page.passPage === page.passPages - 1;
    it.marks = [...(it.wholeMarks ?? []), ...(last ? it.marks : [])];
    if (!last) it.chars.length = it.wholeChars;
  }
  return it;
}

/**
 * Size of a path, to tell whether it changed since it was copied from the clip.
 * @param {{pts: number[]}[]} path Path.
 * @returns {string} Signature: subpath count and point counts.
 */
function pathSignature(path) {
  return path.map((p) => p.pts.length).join(',');
}

/**
 * Twice the signed area of a polygon (shoelace formula).
 * @param {number[]} pts Polygon, flat [x, y, …].
 * @returns {number} Signed area × 2.
 */
function signedArea(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i += 2) {
    const j = (i + 2) % n;
    a += pts[i] * pts[j + 1] - pts[j] * pts[i + 1];
  }
  return a;
}

/**
 * A polygon with its points in reverse order.
 * @param {number[]} pts Polygon, flat [x, y, …].
 * @returns {number[]} Reversed polygon.
 */
function reversed(pts) {
  const out = [];
  for (let i = pts.length - 2; i >= 0; i -= 2) out.push(pts[i], pts[i + 1]);
  return out;
}

/**
 * True if a polygon is convex (all turns in one direction; collinear points allowed).
 * @param {ArrayLike<number>} pts Polygon, flat [x, y, …].
 * @returns {boolean} Convex.
 */
function convex(pts) {
  const n = pts.length / 2;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const k = (i + 2) % n;
    const cross = (pts[2 * j] - pts[2 * i]) * (pts[2 * k + 1] - pts[2 * j + 1]) - (pts[2 * j + 1] - pts[2 * i + 1]) * (pts[2 * k] - pts[2 * j]);
    if (Math.abs(cross) < 1e-9) continue;
    if (sign && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return true;
}

/**
 * Cuts a polygon to a convex polygon (Sutherland-Hodgman against each of its edges).
 * @param {ArrayLike<number>} poly Polygon, flat [x, y, …].
 * @param {ArrayLike<number>} clipPoly Convex polygon, flat [x, y, …], either direction.
 * @returns {number[]} The part of the polygon inside the convex polygon (empty if none).
 */
function clipToConvex(poly, clipPoly) {
  let pts = Array.from(poly);
  const m = clipPoly.length / 2;
  const dir = Math.sign(signedArea(clipPoly)) || 1;
  for (let e = 0; e < m && pts.length; e++) {
    const cx = clipPoly[2 * e];
    const cy = clipPoly[2 * e + 1];
    const ex = clipPoly[2 * ((e + 1) % m)] - cx;
    const ey = clipPoly[2 * ((e + 1) % m) + 1] - cy;
    if (!ex && !ey) continue;
    // positive: on the inner side of the edge
    const side = (x, y) => dir * (ex * (y - cy) - ey * (x - cx));
    const out = [];
    const n = pts.length / 2;
    for (let i = 0; i < n; i++) {
      const ax = pts[2 * i];
      const ay = pts[2 * i + 1];
      const j = (i + 1) % n;
      const bx = pts[2 * j];
      const by = pts[2 * j + 1];
      const da = side(ax, ay);
      const db = side(bx, by);
      if (da >= 0) out.push(ax, ay);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
      }
    }
    pts = out;
  }
  return pts;
}

/**
 * Cuts a polygon to a rectangle (Sutherland-Hodgman against the four edges).
 * @param {ArrayLike<number>} poly Polygon, flat [x, y, …].
 * @param {number[]} r Rectangle [x0, y0, x1, y1].
 * @returns {number[]} The polygon inside the rectangle (empty if none).
 */
function clipToRect(poly, r) {
  let pts = Array.from(poly);
  const edges = [[0, r[0], 1], [0, r[2], -1], [1, r[1], 1], [1, r[3], -1]];
  for (const [axis, v, dir] of edges) {
    const out = [];
    const n = pts.length / 2;
    for (let i = 0; i < n; i++) {
      const ax = pts[2 * i];
      const ay = pts[2 * i + 1];
      const j = (i + 1) % n;
      const bx = pts[2 * j];
      const by = pts[2 * j + 1];
      const da = ((axis ? ay : ax) - v) * dir;
      const db = ((axis ? by : bx) - v) * dir;
      if (da >= 0) out.push(ax, ay);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
      }
    }
    pts = out;
    if (!pts.length) break;
  }
  return pts;
}
