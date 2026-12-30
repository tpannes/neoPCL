/**
 * HP-GL/2 interpreter for HP-GL/2 blocks inside PCL 5 jobs (TRM chapters 17–23; constitution
 * 1.3.0). It executes the instructions of a block against the HP-GL/2 state (state.js) and turns
 * what they draw into display list marks of type `path`: filled polygons in device dots that the
 * rasterizer fills with the non-zero or even-odd rule.
 *
 * Supported: configuration (IN, DF, IP, IR, IW, RO, SC, PG/RP ignored), vectors (PA, PR, PU, PD,
 * PE, AA, AR, AT, RT, BZ, BR, CI), polygons (PM, FP, EP, RA, RR, EA, ER, WG, EW), line and fill
 * attributes (FT, LA, LT, UL, PW, WU, SP, SV, TR, RF, AC), the palette (NP, PC, CR, MC) and
 * labels (LB, SD, AD, SS, SA, FI, FN, SI, SR, SL, DI, DR, DV, LO, ES, CP, DT, TD, CF) drawn with
 * outline fonts at any angle. Other instructions are reported and skipped (Principle I).
 *
 * Simplifications, each stated where it is made: fill patterns are drawn as their average color
 * like PCL patterns (rasterizer.js); the Stick font is replaced by a fixed-pitch substitute.
 */

import { HpglParser, decodePE } from './parser.js';
import {
  PLU, DEFAULT_WIDTH_MM, DEFAULT_WIDTH_REL, DEFAULT_LINE_TYPES, createGlState, defaultFontDef, defaultValues,
  setDefaultScalingPoints, toRotation, fromRotation, toPage, fromPage, scaling, hpglPalette, frameUnits,
} from './state.js';
import { arcPoints, bezierPoints, dashPolyline, strokePolyline } from './geometry.js';
import { U } from '../pcl/state.js';
import { crossHatch, density } from '../color/patterns.js';
import { defaultCidPalette, penToRGB, setPenRange, wrapPen } from '../color/color.js';
import { outlinePolygons } from '../fonts/truetype.js';

/** Instructions that are accepted without effect on a page image. */
const IGNORED = new Set(['CO', 'RP', 'QL', 'PS', 'OI', 'OP', 'OW', 'OE', 'OS', 'OT', 'PP', 'EC', 'FR', 'NR', 'MG', 'VS', 'MT']);

/** Instructions executed in polygon mode (TRM 21-35, table 21-19; DT also changes the parser). */
const POLYGON_MODE = new Set(['DF', 'IN', 'AA', 'AR', 'AT', 'BR', 'BZ', 'CI', 'PA', 'PD', 'PE', 'PR', 'PU', 'RT', 'PM', 'CO', 'DT']);
/** Instructions that move the carriage return point to the pen (TRM 23-5; PD and PU with points do too). */
const CR_POINT = new Set(['AA', 'AR', 'AT', 'RT', 'BZ', 'BR', 'DF', 'DI', 'DR', 'DV', 'IN', 'LO', 'PA', 'PE', 'PR', 'RO']);

/** Instructions that clear the unused rest of a line pattern (TRM table 22-11; LT with a type does too). */
const CLEARS_RESIDUE = new Set(['AC', 'LA', 'PW', 'RF', 'SP', 'TR', 'UL', 'WU', 'DF', 'IN', 'IP', 'IR', 'IW', 'RO', 'SC']);

/** Width of character edges (CF) as a share of the font size; the manual leaves it open. */
const EDGE_WIDTH = 0.02;
/** Options of the fill types (FT) that were never given: 0 as line spacing is 1 % of P1–P2. */
const FILL_DEFAULTS = { 10: [100, 0], 11: [1, 0], 21: [1, 0] };
/** Options of the screen types (SV) that were never given. */
const SCREEN_DEFAULTS = { 1: [100, 0], 2: [1, 0], 21: [1, 0] };

/**
 * An integer parameter: fractions are rounded to the nearest integer (TRM 17-10).
 * @param {number} v Parameter.
 * @returns {number} Integer.
 */
function int(v) {
  return Math.round(v) + 0; // no −0
}

/**
 * A subpolygon whose edges are all drawn.
 * @param {number[]} pts Points.
 * @returns {{pts: number[], down: boolean[]}} Subpolygon of the polygon buffer: its points, and
 *   for the edge after each point (the last one closes it) if the pen was down.
 */
function allDown(pts) {
  return { pts, down: new Array(pts.length / 2).fill(true) };
}

/**
 * Executes HP-GL/2 for one interpreter.
 */
export class HpglContext {
  /**
   * @param {import('../pcl/interpreter.js').Interpreter} interp PCL interpreter (state, marks,
   *   diagnostics, coordinates, fonts).
   */
  constructor(interp) {
    this.interp = interp;
    this.parser = new HpglParser((ins) => this.#execute(ins));
    /** Pending polyline in plotter units (pen down sequence) and its line type phase. */
    this.line = null;
    this.phase = { pos: 0 };
    /** Where the last line with a pattern ended, in plotter units: one that goes on there carries on the pattern. */
    this.residueAt = null;
  }

  /**
   * The PCL printer state of the interpreter.
   * @returns {object} PCL state.
   */
  get s() {
    return this.interp.s;
  }

  /**
   * The HP-GL/2 state (part of the PCL state, so it is copied with snapshots and macro calls).
   * @returns {object} HP-GL/2 state.
   */
  get gl() {
    return this.interp.s.gl;
  }

  // ---------------------------------------------------------------- entering and leaving

  /**
   * Enter HP-GL/2 mode (TRM 18-13, `Esc%#B`).
   * @param {number} v 0 = pen at the previous HP-GL/2 position, 1 = pen at the PCL cursor
   *   (2 and 3 as 0 and 1).
   * @returns {void}
   */
  enter(v) {
    const s = this.s;
    const gl = this.gl;
    gl.savedCursor = [s.x, s.y];
    gl.entered = true;
    if (v & 1) {
      const [x, y] = this.interp.cursorAtDirectionZero();
      gl.pen = fromPage(gl, s.pf, x, y);
      gl.label.crPoint = gl.pen.slice();
    }
    this.parser.term = gl.label.term;
    this.parser.printTerminator = gl.label.termMode === 0;
    this.line = null;
  }

  /**
   * Data of the block (any piece of it).
   * @param {Uint8Array} bytes Buffer.
   * @param {number} start First byte.
   * @param {number} length Number of bytes.
   * @param {number} offset Job offset of the first byte.
   * @returns {void}
   */
  data(bytes, start, length, offset) {
    this.parser.feed(bytes, start, length, offset);
  }

  /**
   * Puts the block being read aside while an overlay macro runs, which may have HP-GL/2 blocks of
   * its own (PG in the HP-GL/2 personality ends the page inside the block).
   * @returns {object} What resume() takes.
   */
  suspend() {
    const { parser, line, phase, residueAt, at, rejected } = this;
    this.parser = new HpglParser((ins) => this.#execute(ins));
    this.line = null;
    this.phase = { pos: 0 };
    this.residueAt = null;
    return { parser, line, phase, residueAt, at, rejected };
  }

  /**
   * Goes on with the block put aside.
   * @param {object} block Result of suspend().
   * @returns {void}
   */
  resume(block) {
    Object.assign(this, block);
  }

  /**
   * End of the block: an unfinished instruction is executed, pending lines are drawn.
   * @returns {void}
   */
  endBlock() {
    this.parser.end();
    this.#flushLine();
  }

  /**
   * Enter PCL mode (TRM 18-14, `Esc%#A`).
   * @param {number} v 0 = cursor back where it was, 1 = cursor at the pen position.
   * @returns {void}
   */
  leave(v) {
    this.#flushLine();
    const s = this.s;
    const gl = this.gl;
    if (v & 1) {
      const [x, y] = toPage(gl, s.pf, gl.pen[0], gl.pen[1]);
      this.interp.setCursorAtDirectionZero(Math.max(0, Math.min(s.oriW, x)), Math.max(0, Math.min(s.oriH, y)));
    } else if (gl.savedCursor) [s.x, s.y] = gl.savedCursor;
    // what HP-GL/2 has drawn is printable data: the cursor no longer floats (IG 8-6)
    if (this.interp.marked) s.capFloating = false;
  }

  /**
   * A page was ejected: the pen goes to the lower left corner of the frame (TRM 19-39).
   * @returns {void}
   */
  pageEjected() {
    this.line = null;
    this.residueAt = null;
    const gl = this.gl;
    gl.pen = toRotation(gl.ro, 0, 0, this.s.pf);
    gl.label.crPoint = gl.pen.slice();
    gl.pm = null;
  }

  /**
   * The HP-GL/2 state an overlay macro starts with (TRM table 12-2): the pen position, the scaling
   * points, the soft-clip window and the line and fill attributes (the group of this name in TRM
   * table 3-2) are those of the page, everything else has its default. So the coordinate system is
   * no longer rotated: as after `RO0`, the pen stays at its place on the page, while P1, P2 and the
   * window keep their coordinates (TRM 19-35).
   * @returns {object} HP-GL/2 state.
   */
  overlayState() {
    const { gl } = this;
    const { pf } = this.s;
    const fresh = createGlState(pf);
    for (const key of ['p1', 'p2', 'wu', 'pw', 'sp', 'la', 'lt', 'ltPrev', 'ul', 'sm', 'ft', 'ftOptions', 'ac', 'rf', 'sv', 'svOptions', 'tr']) fresh[key] = gl[key];
    fresh.pen = fromRotation(gl.ro, gl.pen[0], gl.pen[1], pf);
    fresh.label.crPoint = fresh.pen.slice();
    // without scaling, the window has the plotter units it had with it
    fresh.iw = gl.iwUser ? this.#windowPlu(gl.iwUser) : gl.iw;
    return fresh;
  }

  // ---------------------------------------------------------------- instructions

  /**
   * Executes one instruction.
   * @param {import('./parser.js').Instruction} ins Instruction.
   * @returns {void}
   */
  #execute(ins) {
    const gl = this.gl;
    const a = ins.args;
    const op = ins.op;
    this.at = ins.offset;
    this.rejected = false;
    // in polygon mode every other instruction is ignored (TRM 21-35, table 21-19)
    if (gl.pm && !POLYGON_MODE.has(op)) return;
    // a pen-down sequence ends with any instruction that does not continue it
    if (!(op === 'PD' || op === 'PA' || op === 'PR' || op === 'PE' || op === 'AA' || op === 'AR' || op === 'AT'
      || op === 'RT' || op === 'BZ' || op === 'BR' || op === 'CO')) this.#flushLine();
    if (CLEARS_RESIDUE.has(op) || (op === 'LT' && a.length && a[0] !== 99)) this.residueAt = null;
    switch (op) {
      // ---- configuration and status group (TRM 19)
      case 'IN': this.#initialize(); break;
      case 'BP': this.#startColor(); break;
      // a page advance in the HP-GL/2 personality only (ignored inside PCL 5, TRM 19-26)
      case 'PG': this.#flushLine(); this.interp.advancePage(this.at); break;
      case 'DF': defaultValues(gl); this.parser.term = 3; this.parser.printTerminator = false; break;
      case 'IP': this.#inputP1P2(a, false); break;
      case 'IR': this.#inputP1P2(a, true); break;
      case 'IW': this.#inputWindow(a); break;
      case 'RO': this.#rotate(a[0] ?? 0); break;
      case 'SC': this.#scale(a); break;
      // ---- vector group (TRM 20)
      case 'PU': gl.down = false; this.#plot(a, gl.abs); break;
      case 'PD':
        gl.down = true;
        // a pen lowered without a move leaves a dot (TRM 22-24)
        if (a.length < 2 && !gl.pm) this.line ??= gl.pen.slice();
        this.#plot(a, gl.abs);
        break;
      case 'PA': gl.abs = true; this.#plot(a, true); break;
      case 'PR': gl.abs = false; this.#plot(a, false); break;
      case 'PE': this.#polylineEncoded(ins.data ?? []); break;
      case 'AA': this.#arc(a, true); break;
      case 'AR': this.#arc(a, false); break;
      case 'AT': this.#arc3(a, true); break;
      case 'RT': this.#arc3(a, false); break;
      case 'BZ': this.#bezier(a, true); break;
      case 'BR': this.#bezier(a, false); break;
      case 'CI': this.#circle(a); break;
      // ---- polygon group (TRM 21)
      case 'PM': this.#polygonMode(a[0] ?? 0); break;
      case 'FP': this.#fillBuffer(a[0] === 1 ? 'nonzero' : 'evenodd'); break;
      case 'EP': this.#edgeBuffer(); break;
      case 'RA': this.#rectangle(a, true, true); break;
      case 'RR': this.#rectangle(a, false, true); break;
      case 'EA': this.#rectangle(a, true, false); break;
      case 'ER': this.#rectangle(a, false, false); break;
      case 'WG': this.#wedge(a, true); break;
      case 'EW': this.#wedge(a, false); break;
      // ---- line and fill attributes group (TRM 22)
      case 'AC': if (this.#complete(op, a, 2)) gl.ac = a.length ? [a[0], a[1]] : null; break;
      case 'FT': this.#fillType(a); break;
      case 'LA': this.#lineAttributes(a); break;
      case 'LT': this.#lineType(a); break;
      case 'UL': this.#userLineType(a); break;
      case 'PW': this.#penWidth(a); break;
      case 'WU': this.#penWidthUnit(a); break;
      case 'SP': gl.sp = Math.max(0, int(a[0] ?? 0)); break;
      case 'SV': this.#screenedVectors(a); break;
      case 'TR': gl.tr = a[0] === 0 ? 0 : 1; break;
      case 'RF': this.#rasterFill(a); break;
      case 'SM': gl.sm = ins.text ? ins.text[0] : null; break;
      // ---- palette (PCL 5 Color TRM, HP-GL/2 palette commands)
      case 'NP': this.#numberOfPens(a[0] ?? 8); break;
      case 'PC': this.#programPen(a); break;
      case 'CR': this.#colorRange(a); break;
      case 'MC': this.#mergeControl(a); break;
      // ---- character group (TRM 23)
      case 'LB': this.#label(ins.text ?? []); break;
      case 'DT': gl.label.term = ins.args[0] ?? 3; gl.label.termMode = ins.args[1] ?? 1; break;
      case 'SD': this.#fontDefinition('sd', 'fi', a); break;
      case 'AD': this.#fontDefinition('ad', 'fn', a); break;
      case 'SS': gl.label.alt = false; break;
      case 'SA': gl.label.alt = true; break;
      // the alternate font stays in use; there is no default ID (TRM 23-54)
      case 'FI': if (a.length) gl.label.fi = int(a[0]); break;
      case 'FN': if (a.length) gl.label.fn = int(a[0]); break;
      case 'SI': if (this.#complete(op, a, 2)) gl.label.size = a.length ? { rel: false, w: a[0], h: a[1] } : null; break;
      case 'SR': if (this.#complete(op, a, 2)) gl.label.size = { rel: true, w: a[0] ?? 0.75, h: a[1] ?? 1.5 }; break;
      case 'SL': gl.label.slant = a[0] ?? 0; break;
      case 'DI': this.#labelDirection(op, a); break;
      case 'DR': this.#labelDirection(op, a); break;
      case 'DV': this.#textPath(a); break;
      case 'LO': this.#labelOrigin(a); break;
      case 'ES': gl.label.es = [a[0] ?? 0, a[1] ?? 0]; break;
      case 'CP': this.#characterPlot(a); break;
      case 'TD': gl.label.td = a[0] === 1 ? 1 : 0; break;
      case 'CF': this.#characterFill(a); break;
      case 'SB': gl.label.sb = a[0] === 1 ? 1 : 0; break;
      default:
        if (!IGNORED.has(op)) this.#unsupported(op);
    }
    // the carriage return point moves to the pen (TRM 23-5, table 23-3)
    // but not with an ignored instruction
    if (this.rejected) return;
    if (CR_POINT.has(op) || ((op === 'PD' || op === 'PU') && a.length >= 2)) this.gl.label.crPoint = this.gl.pen.slice();
  }

  /**
   * DI and DR (TRM 23-29, 23-37): label direction, absolute or relative to P1 and P2. Without
   * parameters the label runs along the X axis; 0,0 leaves the instruction ignored.
   * @param {'DI'|'DR'} op Mnemonic.
   * @param {number[]} a Run, rise.
   * @returns {void}
   */
  #labelDirection(op, a) {
    if (a.length && (a.length < 2 || (!a[0] && !a[1]))) {
      this.#outOfRange(op, a);
      return;
    }
    this.gl.label.dir = { rel: op === 'DR', run: a[0] ?? 1, rise: a[1] ?? 0 };
  }

  /**
   * DV (TRM 23-46): text path (0 right, 1 down, 2 left, 3 up) and line feed direction (0 normal,
   * 1 reversed); values outside 0–3 and 0–1 leave the instruction ignored.
   * @param {number[]} a Path, line.
   * @returns {void}
   */
  #textPath(a) {
    const path = int(a[0] ?? 0);
    const line = int(a[1] ?? 0);
    if (path < 0 || path > 3 || line < 0 || line > 1) {
      this.#outOfRange('DV', a);
      return;
    }
    this.gl.label.dv = path;
    this.gl.label.dvLine = line;
  }

  /**
   * LO (TRM 23-62): label origin 1–9, 11–19 or 21; other values leave the instruction ignored.
   * @param {number[]} a Position.
   * @returns {void}
   */
  #labelOrigin(a) {
    const lo = int(a[0] ?? 1);
    if (lo < 1 || lo === 10 || lo === 20 || lo > 21) this.#outOfRange('LO', a);
    else this.gl.label.lo = lo;
  }

  /**
   * CF (TRM 23-20): fill mode of label characters and the pen of their edges (0 = no edge). A
   * mode without pen edges with the current pen, which shows with the modes 1 and 3 only.
   * @param {number[]} a Fill mode, edge pen.
   * @returns {void}
   */
  #characterFill(a) {
    const mode = int(a[0] ?? 0);
    if (mode < 0 || mode > 3) {
      this.#outOfRange('CF', a);
      return;
    }
    this.gl.label.cf = { mode, pen: a.length >= 2 ? Math.abs(int(a[1])) : mode === 0 ? 0 : null };
  }

  /**
   * MC (PCL 5 Color TRM 7-6): logical operation, the same one that `Esc*l#O` sets; without an
   * opcode 252 with merge control off and 168 with merge control on.
   * @param {number[]} a Mode, opcode.
   * @returns {void}
   */
  #mergeControl(a) {
    const mode = int(a[0] ?? 0);
    if (mode !== 0 && mode !== 1) {
      this.#outOfRange('MC', a);
      return;
    }
    this.s.rop = a.length >= 2 ? Math.max(0, Math.min(255, int(a[1]))) : mode ? 168 : 252;
  }

  /**
   * CR (PCL 5 Color TRM 7-18): range of the color components; a range without extent or with
   * values missing leaves the instruction ignored.
   * @param {number[]} a Black and white references of red, green and blue.
   * @returns {void}
   */
  #colorRange(a) {
    if (a.length && (a.length < 6 || a[0] === a[1] || a[2] === a[3] || a[4] === a[5])) {
      this.#outOfRange('CR', a);
      return;
    }
    if (this.#locked('CR')) return;
    // the references are those of the palette, which PCL (CID, Esc*v#I) uses too (IG 14-31)
    const r = a.length ? a : [0, 255, 0, 255, 0, 255];
    setPenRange(this.#programmable(), [r[0], r[2], r[4]], [r[1], r[3], r[5]]);
  }

  /**
   * WU (TRM 22-46): unit of the pen widths, which get their defaults; types other than 0 and 1
   * leave the instruction ignored.
   * @param {number[]} a Type.
   * @returns {void}
   */
  #penWidthUnit(a) {
    const type = int(a[0] ?? 0);
    if (type !== 0 && type !== 1) {
      this.#outOfRange('WU', a);
      return;
    }
    this.gl.wu = type;
    this.gl.pw = { all: type ? DEFAULT_WIDTH_REL : DEFAULT_WIDTH_MM, pens: {} };
  }

  /**
   * Reports an instruction left out because a parameter is outside its functional range (TRM
   * 17-10: such values "may produce unexpected results"; HP printers ignore the instruction).
   * @param {string} op Mnemonic.
   * @param {number[]} a Parameters.
   * @returns {void}
   */
  #outOfRange(op, a) {
    this.rejected = true;
    this.interp.report('hpglUnsupported', `HP-GL/2 ${op}${a.join(',')}: a parameter is outside its range; the instruction is ignored`, this.at, {
      key: `glrange${op}`, params: { command: op },
    });
  }

  /**
   * Checks an instruction that takes a fixed number of parameters or none: with only some of them
   * it is reported and ignored.
   * @param {string} op Mnemonic.
   * @param {number[]} a Parameters.
   * @param {number} n Number of parameters.
   * @returns {boolean} True if the instruction is complete.
   */
  #complete(op, a, n) {
    if (!a.length || a.length >= n) return true;
    this.rejected = true;
    this.interp.report('hpglUnsupported', `HP-GL/2 ${op}${a.join(',')}: ${a.length} of ${n} parameters; the instruction is ignored`, this.at, {
      key: `glcount${op}`, params: { command: op },
    });
    return false;
  }

  /**
   * Reports an HP-GL/2 instruction that is not (fully) supported.
   * @param {string} op Mnemonic.
   * @param {string} [what] What is not supported.
   * @returns {void}
   */
  #unsupported(op, what) {
    this.interp.report('hpglUnsupported', what ? `HP-GL/2 ${op}: ${what}` : `HP-GL/2 instruction ${op} is not supported and is skipped`, this.at, {
      key: `gl${op}`, params: { command: op },
    });
  }

  // ---------------------------------------------------------------- configuration

  /**
   * IN (TRM 19-21): defaults, pen up at the lower left corner of the frame, no rotation, P1/P2
   * at the frame corners, metric pen width 0.35 mm. In a color job the HP-GL/2 palette replaces
   * the current palette (PCL 5 Color TRM, "HP-GL/2 Imaging Mode"), also a fixed one of Simple
   * Color (IG 14-29, 14-31); while the job still has the black-and-white palette of a reset, it
   * is kept (a monochrome PCL 5e printer has two pens).
   * @returns {void}
   */
  #initialize() {
    const s = this.s;
    const saved = s.gl.savedCursor;
    s.gl = createGlState(s.pf);
    s.gl.entered = true;
    s.gl.savedCursor = saved;
    s.rop = 252; // MC is defaulted by IN, not by DF (PCL 5 Color TRM 7-6)
    this.parser.term = 3;
    this.parser.printTerminator = false;
    this.#startColor();
  }

  /**
   * The palette part of IN and BP (IG 14-5, 14-29): the 8 pens of HP-GL/2, which NP, PC and CR may
   * change. A black-and-white palette stays until one of them does, but is no longer locked.
   * @returns {void}
   */
  #startColor() {
    const p = this.s.palette;
    if (p.simple && p.colors.length <= 2) p.unlocked = true;
    else this.#setPalette(hpglPalette(8));
  }

  /**
   * IP / IR (TRM 19-23, 19-26): sets the scaling points.
   * @param {number[]} a Parameters.
   * @param {boolean} relative IR: percentages of the picture frame.
   * @returns {void}
   */
  #inputP1P2(a, relative) {
    const gl = this.gl;
    const pf = this.s.pf;
    if (a.length < 2) {
      setDefaultScalingPoints(gl, pf);
      return;
    }
    const { fw, fh } = frameUnits(pf);
    const swap = gl.ro === 90 || gl.ro === 270;
    const w = swap ? fh : fw;
    const h = swap ? fw : fh;
    const pt = (x, y) => (relative ? [(x / 100) * w, (y / 100) * h] : [x, y]);
    const d = [gl.p2[0] - gl.p1[0], gl.p2[1] - gl.p1[1]];
    gl.p1 = pt(a[0], a[1]);
    // with only P1 given, P2 keeps its distance to P1
    gl.p2 = a.length >= 4 ? pt(a[2], a[3]) : [gl.p1[0] + d[0], gl.p1[1] + d[1]];
    // P2 cannot share a coordinate with P1: it moves 1 plotter unit on (TRM 19-24, 19-27)
    if (gl.p2[0] === gl.p1[0]) gl.p2[0] += 1;
    if (gl.p2[1] === gl.p1[1]) gl.p2[1] += 1;
  }

  /**
   * IW (TRM 19-29): soft-clip window in user units; without parameters the picture frame.
   * @param {number[]} a Parameters.
   * @returns {void}
   */
  #inputWindow(a) {
    const gl = this.gl;
    if (!this.#complete('IW', a, 4)) return;
    gl.iwUser = null;
    if (!a.length) {
      gl.iw = null;
      return;
    }
    // with scaling on the window keeps its user coordinates: a later IP or IR moves it on the
    // page until an SC binds it to its plotter units (TRM 19-29)
    if (gl.sc) gl.iwUser = a.slice(0, 4);
    gl.iw = this.#windowPlu(a);
  }

  /**
   * A window given by two corners in user units, in plotter units of the current scaling.
   * @param {number[]} a x0, y0, x1, y1.
   * @returns {number[]} x0, y0, x1, y1 (ordered).
   */
  #windowPlu(a) {
    const [x0, y0] = this.#toPlu(a[0], a[1]);
    const [x1, y1] = this.#toPlu(a[2], a[3]);
    return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  }

  /**
   * RO (TRM 19-34): the pen stays where it is on the page; P1 and P2 keep their values.
   * @param {number} angle 0, 90, 180 or 270.
   * @returns {void}
   */
  #rotate(angle) {
    const gl = this.gl;
    const pf = this.s.pf;
    const ro = angle;
    if (![0, 90, 180, 270].includes(ro)) {
      this.#outOfRange('RO', [angle]);
      return;
    }
    const [fx, fy] = fromRotation(gl.ro, gl.pen[0], gl.pen[1], pf);
    gl.ro = ro;
    gl.pen = toRotation(ro, fx, fy, pf);
  }

  /**
   * SC (TRM 19-40): scaling on or off.
   * @param {number[]} a Parameters.
   * @returns {void}
   */
  #scale(a) {
    const gl = this.gl;
    // a range without extent, a factor of 0 or missing parameters: ignored (TRM 19-42)
    const type = int(a[4] ?? 0);
    const factors = type === 2;
    if (a.length && (a.length < 4 || type < 0 || type > 2 || (factors ? !a[1] || !a[3] : a[0] === a[1] || a[2] === a[3]))) {
      this.#outOfRange('SC', a);
      return;
    }
    // SC binds a window given in user units to its plotter units of the scaling so far (TRM 19-29)
    if (gl.iwUser) {
      gl.iw = this.#windowPlu(gl.iwUser);
      gl.iwUser = null;
    }
    if (a.length < 4) {
      gl.sc = null;
      return;
    }
    const percent = (v) => Math.max(0, Math.min(100, v ?? 50));
    gl.sc = { type, xmin: a[0], xmax: a[1], ymin: a[2], ymax: a[3], left: percent(a[5]), bottom: percent(a[6]) };
  }

  // ---------------------------------------------------------------- coordinates

  /**
   * User units to plotter units of the current rotation.
   * @param {number} x X.
   * @param {number} y Y.
   * @returns {[number, number]} Plotter units.
   */
  #toPlu(x, y) {
    const t = scaling(this.gl);
    return [t.ax * x + t.bx, t.ay * y + t.by];
  }

  /**
   * A relative move in user units to plotter units.
   * @param {number} dx X increment.
   * @param {number} dy Y increment.
   * @returns {[number, number]} Increment in plotter units.
   */
  #deltaToPlu(dx, dy) {
    const t = scaling(this.gl);
    return [t.ax * dx, t.ay * dy];
  }

  /**
   * Plotter units of the current rotation to device dots.
   * @param {number} px X.
   * @param {number} py Y.
   * @returns {[number, number]} Device position.
   */
  #device(px, py) {
    const [x, y] = toPage(this.gl, this.s.pf, px, py);
    return this.interp.orientedToDevice(x, y);
  }

  /**
   * A list of plotter unit points to device dots.
   * @param {number[]} pts Points.
   * @returns {number[]} Device points.
   */
  #devicePoints(pts) {
    const out = new Array(pts.length);
    for (let i = 0; i < pts.length; i += 2) {
      const [x, y] = this.#device(pts[i], pts[i + 1]);
      out[i] = x;
      out[i + 1] = y;
    }
    return out;
  }

  /**
   * Device dots per plotter unit (picture frame scaling, geometric mean of both axes).
   * @returns {number} Dots per plotter unit.
   */
  #dotsPerPlu() {
    const { kx, ky } = frameUnits(this.s.pf);
    return Math.sqrt(kx * ky) * this.interp.k;
  }

  /**
   * Picture frame scaling (TRM 18-3): the size of the frame relative to the HP-GL/2 plot size.
   * Sizes given in millimetres, centimetres and points are scaled with the rest of the image.
   * @param {boolean} [smaller] The smaller ratio of the two axes (pen widths, TRM 22-29) instead
   *   of their geometric mean.
   * @returns {number} Factor (1 without a plot size).
   */
  #frameScale(smaller = false) {
    const { kx, ky } = frameUnits(this.s.pf);
    return (smaller ? Math.min(kx, ky) : Math.sqrt(kx * ky)) / PLU;
  }

  /**
   * The effective window (TRM 17-19): picture frame, soft-clip window and logical page, as a
   * device rectangle.
   * @returns {number[]|null} x0, y0, x1, y1, or null if nothing is inside all of them.
   */
  #clip() {
    const s = this.s;
    const pf = s.pf;
    let x0 = Math.max(0, pf.x);
    let y0 = Math.max(0, pf.y);
    let x1 = Math.min(s.oriW, pf.x + pf.w);
    let y1 = Math.min(s.oriH, pf.y + pf.h);
    const iw = this.gl.iwUser ? this.#windowPlu(this.gl.iwUser) : this.gl.iw;
    if (iw) {
      const [ax, ay] = toPage(this.gl, pf, iw[0], iw[1]);
      const [bx, by] = toPage(this.gl, pf, iw[2], iw[3]);
      x0 = Math.max(x0, Math.min(ax, bx));
      y0 = Math.max(y0, Math.min(ay, by));
      x1 = Math.min(x1, Math.max(ax, bx));
      y1 = Math.min(y1, Math.max(ay, by));
    }
    if (x0 >= x1 || y0 >= y1) return null;
    const [dx0, dy0] = this.interp.orientedToDevice(x0, y0);
    const [dx1, dy1] = this.interp.orientedToDevice(x1, y1);
    return [Math.min(dx0, dx1), Math.min(dy0, dy1), Math.max(dx0, dx1), Math.max(dy0, dy1)];
  }

  // ---------------------------------------------------------------- pens and paints

  /**
   * Color of a pen: an entry of the current palette (PCL 5 Color TRM: PCL and HP-GL/2 share the
   * palette). Pens beyond the palette wrap around the non-white pens; with the black-and-white
   * palette every pen except 0 is black.
   * @param {number} pen Pen number.
   * @returns {number[]} RGB.
   */
  #penColor(pen) {
    const colors = this.s.palette.colors;
    return colors[Math.max(0, wrapPen(pen, colors.length))];
  }

  /**
   * Paint for HP-GL/2 marks: pen color, pattern density and the PCL print model (the
   * logical operation, which MC shares with PCL; HP-GL/2 transparency mode TR is pattern transparency).
   * @param {number[]} color RGB.
   * @param {number} dens Share of the area the pattern covers.
   * @returns {object} Paint.
   */
  #paint(color, dens) {
    const s = this.s;
    const gl = this.gl;
    return { color: color.slice(), density: dens, image: null, rop: s.rop, st: s.sourceTransparent, pt: gl.tr === 1 };
  }

  /**
   * Line width of the selected pen in device dots (TRM 22-29): metric in mm or relative to the
   * P1–P2 diagonal; at least one dot (PW 0 is the thinnest line the printer draws).
   * @returns {number} Width.
   */
  #lineWidth() {
    const gl = this.gl;
    // a pen beyond the palette is the pen SP's modulo function gives (Color TRM 7-17)
    const w = gl.pw.pens[gl.sp === null ? null : wrapPen(gl.sp, this.s.palette.colors.length)] ?? gl.pw.all;
    let dots;
    if (gl.wu === 1) {
      const diag = Math.hypot(gl.p2[0] - gl.p1[0], gl.p2[1] - gl.p1[1]);
      dots = (w / 100) * diag * this.#dotsPerPlu();
    } else dots = (w / 25.4) * U * this.interp.k * this.#frameScale(true);
    return Math.max(1, dots);
  }

  /**
   * Density of the current fill type (TRM 22-9): solid 1, shading by percent, hatching by line
   * width and spacing, PCL patterns by their dots.
   * @returns {number} Density 0–1.
   */
  #fillDensity() {
    const ft = this.gl.ft;
    switch (ft.type) {
      case 3:
      case 4: {
        const d = Math.min(1, this.#lineWidth() / Math.max(1, this.#hatchSpacing() * this.#dotsPerPlu()));
        return (ft.type === 4 ? 1 - (1 - d) * (1 - d) : d) * this.#lineDensity();
      }
      case 10: return Math.max(0, Math.min(100, ft.a)) / 100;
      default: return this.#patternDensity(ft.type === 11 ? 2 : ft.type, ft.a);
    }
  }

  /**
   * Density of a pattern that FT and SV can name.
   * @param {number} type 2 HP-GL/2 raster fill (RF), 21 cross-hatch, 22 PCL user-defined pattern.
   * @param {number} id Index, pattern number or pattern ID.
   * @returns {number} Density (1 for other types and patterns that are not there).
   */
  #patternDensity(type, id) {
    const n = int(id);
    if (type === 2) return this.gl.rf[n] ?? 1;
    const img = type === 21 ? crossHatch(n)
      : type === 22 ? this.interp.store.get('pattern', n, this.interp.resourceOffset(this.at)) : null;
    return img ? density(img) : 1;
  }

  /**
   * Density of screened vectors (TRM 22-39, SV) for lines.
   * @returns {number} Density.
   */
  #lineDensity() {
    const sv = this.gl.sv;
    if (sv.type === 1) return Math.max(0, Math.min(100, sv.a)) / 100;
    return this.#patternDensity(sv.type, sv.a);
  }

  // ---------------------------------------------------------------- marks

  /**
   * Adds a path mark (render mode) and marks the page.
   * @param {number[][]} polys Polygons in device dots.
   * @param {'nonzero'|'evenodd'} rule Fill rule.
   * @param {object} paint Paint.
   * @param {number} minW Thinnest feature in device dots (for sampling).
   * @returns {void}
   */
  #emit(polys, rule, paint, minW) {
    const interp = this.interp;
    interp.marked = true;
    if (interp.indexing || interp.textOnly || polys.length === 0) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const out = [];
    for (const p of polys) {
      if (p.length < 6) continue;
      const f = Float64Array.from(p);
      for (let i = 0; i < f.length; i += 2) {
        if (f[i] < x0) x0 = f[i];
        if (f[i] > x1) x1 = f[i];
        if (f[i + 1] < y0) y0 = f[i + 1];
        if (f[i + 1] > y1) y1 = f[i + 1];
      }
      out.push(f);
    }
    if (!out.length) return;
    const clip = this.#clip();
    if (!clip || x1 < clip[0] || x0 > clip[2] || y1 < clip[1] || y0 > clip[3]) return;
    interp.addMark({
      t: 'path', polys: out, rule, paint, minW, clip,
      bounds: [Math.max(x0, clip[0]), Math.max(y0, clip[1]), Math.min(x1, clip[2]), Math.min(y1, clip[3])],
      row: interp.row, callRow: interp.callRow,
    });
  }

  /**
   * Draws a polyline (plotter units) with the current pen, width, line type and attributes.
   * @param {number[]} pts Points.
   * @param {boolean} closed Closed outline.
   * @returns {void}
   */
  #stroke(pts, closed) {
    const gl = this.gl;
    if (gl.sp === null || pts.length < 2) return;
    if (this.interp.indexing || this.interp.textOnly) {
      this.interp.marked = true;
      return;
    }
    const dev = this.#devicePoints(closed ? [...pts, pts[0], pts[1]] : pts);
    const w = this.#lineWidth();
    const pieces = this.#dashes(dev);
    const polys = [];
    for (const piece of pieces) polys.push(...strokePolyline(piece, w, gl.la, closed && pieces.length === 1 && pieces[0] === dev));
    this.#emit(polys, 'nonzero', this.#linePaint(), w);
  }

  /**
   * Draws a line of a circle, rectangle, wedge or polygon buffer: its pattern starts anew, and the
   * unused rest of the pattern before it comes back afterwards, like the pen position (TRM 22-23).
   * @param {number[]} pts Points (plotter units).
   * @param {boolean} closed Closed outline.
   * @returns {void}
   */
  #strokeShape(pts, closed) {
    const { phase } = this;
    this.phase = { pos: 0 };
    this.#stroke(pts, closed);
    this.phase = phase;
  }

  /**
   * Paint of lines: the selected pen with the screening of SV. A raster fill has the color of
   * pen 1 unless its second option asks for the current pen (TRM 22-40).
   * @returns {object} Paint.
   */
  #linePaint() {
    const gl = this.gl;
    const pen = gl.sv.type === 2 && !gl.sv.b ? 1 : gl.sp;
    return this.#paint(this.#penColor(pen), this.#lineDensity());
  }

  /**
   * Applies the current line type (TRM 22-22) to a device polyline.
   * @param {number[]} dev Device points.
   * @returns {number[][]} Drawn pieces.
   */
  #dashes(dev) {
    const gl = this.gl;
    const lt = gl.lt;
    if (lt.type === null) return [dev];
    const t = Math.abs(lt.type);
    if (t === 0) {
      // dots at the points only
      const out = [];
      for (let i = 0; i < dev.length; i += 2) out.push([dev[i], dev[i + 1], dev[i], dev[i + 1]]);
      return out;
    }
    const pct = gl.ul[t] ?? DEFAULT_LINE_TYPES[t];
    if (!pct) return [dev];
    // pattern length: percent of the P1–P2 diagonal (mode 0) or millimetres (mode 1)
    let len;
    if (lt.mode === 1) len = (lt.len / 25.4) * U * this.interp.k * this.#frameScale();
    else len = (lt.len / 100) * Math.hypot(gl.p2[0] - gl.p1[0], gl.p2[1] - gl.p1[1]) * this.#dotsPerPlu();
    const pattern = pct.map((p) => (p / 100) * len);
    if (lt.type < 0) {
      // adaptive: a whole number of patterns in every vector (TRM 22-24, 22-27)
      const out = [];
      for (let i = 2; i < dev.length; i += 2) {
        const total = Math.hypot(dev[i] - dev[i - 2], dev[i + 1] - dev[i - 1]);
        const k = total / (Math.max(1, Math.round(total / len)) * len) || 1;
        out.push(...dashPolyline(dev.slice(i - 2, i + 2), pattern.map((p) => p * k), { pos: 0 }));
      }
      return out;
    }
    return dashPolyline(dev, pattern, this.phase);
  }

  /**
   * Fills polygons (plotter units) with the current pen and fill type.
   * @param {number[][]} polys Polygons.
   * @param {'nonzero'|'evenodd'} rule Fill rule.
   * @returns {void}
   */
  #fill(polys, rule) {
    const gl = this.gl;
    if (gl.sp === null || polys.length === 0) return;
    if (this.interp.indexing || this.interp.textOnly) {
      this.interp.marked = true;
      return;
    }
    // hatching (FT 3) and cross-hatching (FT 4) are lines with the current line type, line ends
    // and screening (TRM 22-11, 22-39)
    if (gl.ft.type === 3 || gl.ft.type === 4) {
      const lines = this.#hatchLines(polys, rule);
      if (lines) {
        const w = this.#lineWidth();
        const out = [];
        const { phase } = this;
        for (const p of lines) {
          this.phase = { pos: 0 };
          for (const piece of this.#dashes(this.#devicePoints(p))) out.push(...strokePolyline(piece, w, gl.la, false));
        }
        this.phase = phase; // the pattern of the line before is not used up (TRM 22-23)
        this.#emit(out, 'nonzero', this.#linePaint(), 1);
        return;
      }
    }
    const dev = polys.map((p) => this.#devicePoints(p));
    // a fill type of 2 (solid unidirectional) is drawn like 1
    this.#emit(dev, rule, this.#paint(this.#penColor(gl.sp), this.#fillDensity()), 2);
  }

  /**
   * Distance of the lines of a hatched fill (TRM 22-10): given in current units along the X
   * axis; 0 means 1 % of the P1-P2 diagonal.
   * @returns {number} Plotter units.
   */
  #hatchSpacing() {
    const { ft, p1, p2 } = this.gl;
    const spacing = ft.a > 0 ? Math.hypot(...this.#deltaToPlu(ft.a, 0)) : 0;
    return spacing > 0 ? spacing : 0.01 * Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  }

  /**
   * The lines of a hatched fill (FT 3; FT 4 adds the lines at right angles, TRM 22-9): parallel
   * lines at the fill angle through the anchor corner (AC), cut to the inside of the polygons.
   * @param {number[][]} polys Polygons (plotter units).
   * @param {'nonzero'|'evenodd'} rule Fill rule.
   * @returns {number[][]|null} The lines as two points each (plotter units), or null when there
   *   would be too many to draw them one by one.
   */
  #hatchLines(polys, rule) {
    const gl = this.gl;
    const ft = gl.ft;
    const spacing = this.#hatchSpacing();
    if (!(spacing > 0)) return null;
    const anchor = gl.ac ? this.#toPlu(gl.ac[0], gl.ac[1]) : [0, 0];
    const out = [];
    const angles = ft.type === 4 ? [ft.b, ft.b + 90] : [ft.b];
    for (const deg of angles) {
      const t = (deg * Math.PI) / 180;
      const c = Math.cos(t);
      const sn = Math.sin(t);
      // u along the lines, v across them, measured from the anchor corner
      const local = polys.map((p) => {
        const q = new Array(p.length);
        for (let i = 0; i < p.length; i += 2) {
          const dx = p[i] - anchor[0];
          const dy = p[i + 1] - anchor[1];
          q[i] = dx * c + dy * sn;
          q[i + 1] = -dx * sn + dy * c;
        }
        return q;
      });
      let v0 = Infinity;
      let v1 = -Infinity;
      for (const q of local) for (let i = 1; i < q.length; i += 2) {
        v0 = Math.min(v0, q[i]);
        v1 = Math.max(v1, q[i]);
      }
      const k0 = Math.ceil(v0 / spacing);
      const k1 = Math.floor(v1 / spacing);
      if (k1 - k0 > 20000) return null;
      const back = (u, v) => [anchor[0] + u * c - v * sn, anchor[1] + u * sn + v * c];
      for (let k = k0; k <= k1; k++) {
        const v = k * spacing;
        const cross = [];
        for (const q of local) {
          const n = q.length;
          for (let i = 0; i < n; i += 2) {
            const j = (i + 2) % n;
            const va = q[i + 1];
            const vb = q[j + 1];
            if (va === vb || v < Math.min(va, vb) || v >= Math.max(va, vb)) continue;
            cross.push([q[i] + ((v - va) * (q[j] - q[i])) / (vb - va), vb > va ? 1 : -1]);
          }
        }
        cross.sort((a, b) => a[0] - b[0]);
        const segment = (ua, ub) => {
          if (ub > ua) out.push([...back(ua, v), ...back(ub, v)]);
        };
        if (rule === 'evenodd') {
          for (let i = 0; i + 1 < cross.length; i += 2) segment(cross[i][0], cross[i + 1][0]);
        } else {
          // inside while the winding number is not 0
          let wind = 0;
          let from = 0;
          for (const [u, d] of cross) {
            const was = wind;
            wind += d;
            if (was === 0 && wind !== 0) from = u;
            else if (was !== 0 && wind === 0) segment(from, u);
          }
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- vectors

  /**
   * Adds a point to the pending polyline (pen down) or to the polygon buffer, where points count
   * with the pen up too (TRM 21-36).
   * @param {number} x X (plotter units).
   * @param {number} y Y.
   * @param {boolean} down Pen down for this move.
   * @returns {void}
   */
  #moveTo(x, y, down) {
    const gl = this.gl;
    if (gl.pm) {
      const pm = gl.pm;
      // the first point after PM1 (or a circle) starts the next subpolygon
      if (!pm.cur) pm.cur = { pts: [x, y], down: [] };
      else {
        pm.cur.pts.push(x, y);
        pm.cur.down.push(down);
      }
    } else if (down) {
      if (!this.line) this.line = [gl.pen[0], gl.pen[1]];
      this.line.push(x, y);
    } else this.#flushLine();
    gl.pen = [x, y];
  }

  /**
   * Draws the pending polyline. The unused rest of its line pattern (the residue) is carried over
   * into a line that goes on where it ended (TRM 22-23); one that starts elsewhere begins with a
   * new pattern, as with LT99 (TRM 22-24).
   * @returns {void}
   */
  #flushLine() {
    const line = this.line;
    this.line = null;
    if (line) {
      const patterned = this.gl.lt.type !== null;
      const from = this.residueAt;
      if (patterned) {
        if (!from || Math.abs(from[0] - line[0]) > 1e-6 || Math.abs(from[1] - line[1]) > 1e-6) this.phase = { pos: 0 };
        this.residueAt = line.slice(-2);
      }
      // lines that end where they began join there too (TRM 22-17)
      const n = line.length;
      const closed = n >= 8 && Math.abs(line[0] - line[n - 2]) < 1e-6 && Math.abs(line[1] - line[n - 1]) < 1e-6;
      if (closed) line.length -= 2;
      this.#stroke(n >= 4 ? line : [...line, ...line], closed);
    }
  }

  /**
   * PU, PD, PA, PR (TRM 20-30 … 20-46): moves through coordinate pairs.
   * @param {number[]} a Coordinates.
   * @param {boolean} abs Absolute coordinates.
   * @returns {void}
   */
  #plot(a, abs) {
    const gl = this.gl;
    if (gl.sm !== null && !gl.pm && a.length >= 2) this.#symbolsAt(a, abs);
    for (let i = 0; i + 1 < a.length; i += 2) {
      let x;
      let y;
      if (abs) [x, y] = this.#toPlu(a[i], a[i + 1]);
      else {
        const [dx, dy] = this.#deltaToPlu(a[i], a[i + 1]);
        x = gl.pen[0] + dx;
        y = gl.pen[1] + dy;
      }
      this.#moveTo(x, y, gl.down);
    }
  }

  /**
   * PE (TRM 20-34).
   * @param {number[]} data Encoded bytes.
   * @returns {void}
   */
  #polylineEncoded(data) {
    const gl = this.gl;
    const marks = [];
    for (const st of decodePE(data)) {
      if (st.pen !== undefined) {
        if (gl.pm) continue; // SP is not allowed in polygon mode (TRM 20-35)
        this.#flushLine();
        // symbols so far are drawn with the pen of their points
        if (marks.length) this.#symbolsAtPlu(marks.splice(0));
        gl.sp = Math.max(0, int(st.pen));
        continue;
      }
      let x;
      let y;
      if (st.abs) [x, y] = this.#toPlu(st.x, st.y);
      else {
        const [dx, dy] = this.#deltaToPlu(st.x, st.y);
        x = gl.pen[0] + dx;
        y = gl.pen[1] + dy;
      }
      gl.down = !st.up;
      this.#moveTo(x, y, !st.up);
      if (gl.sm !== null && !gl.pm) marks.push(x, y);
    }
    // SM marks every coordinate of PE too (TRM 22-35)
    if (marks.length) this.#symbolsAtPlu(marks);
  }

  /**
   * A curve right after PM1 or a circle starts its subpolygon at the pen: its first chord is not
   * a pen-up move (TRM 20-20).
   * @returns {void}
   */
  #startCurve() {
    const { pm, pen } = this.gl;
    if (pm && !pm.cur) pm.cur = { pts: pen.slice(), down: [] };
  }

  /**
   * Points of an arc given in current units (TRM 20-10): with scaling that is not isotropic it is
   * a part of an ellipse, and a reversed axis turns the angles around.
   * @param {number} cx Centre x (plotter units).
   * @param {number} cy Centre y.
   * @param {number} r Radius (current units).
   * @param {number} start Start angle in degrees from the +X axis towards the +Y axis.
   * @param {number} sweep Sweep angle.
   * @param {number} [chord] Chord angle.
   * @returns {number[]} Points (plotter units).
   */
  #arcPlu(cx, cy, r, start, sweep, chord = 5) {
    const t = scaling(this.gl);
    const pts = arcPoints(0, 0, r, start, sweep, chord);
    for (let i = 0; i < pts.length; i += 2) {
      pts[i] = cx + t.ax * pts[i];
      pts[i + 1] = cy + t.ay * pts[i + 1];
    }
    return pts;
  }

  /**
   * AA / AR (TRM 20-9, 20-13): arc around a centre from the pen position.
   * @param {number[]} a Centre x, y, sweep angle, chord angle.
   * @param {boolean} abs Absolute centre.
   * @returns {void}
   */
  #arc(a, abs) {
    if (a.length < 3) return;
    this.#startCurve();
    const gl = this.gl;
    let cx;
    let cy;
    if (abs) [cx, cy] = this.#toPlu(a[0], a[1]);
    else {
      const [dx, dy] = this.#deltaToPlu(a[0], a[1]);
      cx = gl.pen[0] + dx;
      cy = gl.pen[1] + dy;
    }
    const [px, py] = gl.pen;
    const t = scaling(gl);
    const u = (px - cx) / t.ax;
    const v = (py - cy) / t.ay;
    const pts = this.#arcPlu(cx, cy, Math.hypot(u, v), (Math.atan2(v, u) * 180) / Math.PI, a[2], a[3]);
    for (let i = 2; i < pts.length; i += 2) this.#moveTo(pts[i], pts[i + 1], gl.down);
  }

  /**
   * AT / RT (TRM 20-16, 20-48): arc through an intermediate point to an end point.
   * @param {number[]} a Intermediate x, y, end x, y, chord angle.
   * @param {boolean} abs Absolute points.
   * @returns {void}
   */
  #arc3(a, abs) {
    if (a.length < 4) return;
    this.#startCurve();
    const gl = this.gl;
    // with scaling that is not isotropic the arc is elliptical: a circle once Y is stretched
    const t = scaling(gl);
    const ky = Math.abs(t.ax / t.ay);
    const [px, py] = [gl.pen[0], gl.pen[1] * ky];
    const pt = (x, y) => {
      const [qx, qy] = abs ? this.#toPlu(x, y) : this.#deltaToPlu(x, y);
      return abs ? [qx, qy * ky] : [px + qx, py + qy * ky];
    };
    const [ix, iy] = pt(a[0], a[1]);
    const [ex, ey] = pt(a[2], a[3]);
    const same = (x, y) => Math.abs(x - px) < 1e-9 && Math.abs(y - py) < 1e-9;
    if (same(ex, ey) && !same(ix, iy)) {
      // a circle whose diameter is the line to the intermediate point (TRM 20-17)
      const cx = (px + ix) / 2;
      const cy = (py + iy) / 2;
      const pts = arcPoints(cx, cy, Math.hypot(px - cx, py - cy), (Math.atan2(py - cy, px - cx) * 180) / Math.PI, 360, a[4] ?? 5);
      for (let i = 2; i < pts.length - 2; i += 2) this.#moveTo(pts[i], pts[i + 1] / ky, gl.down);
      this.#moveTo(ex, ey / ky, gl.down);
      return;
    }
    // circle through three points
    const d = 2 * (px * (iy - ey) + ix * (ey - py) + ex * (py - iy));
    // (in relation to the distances, which scaling may make very long)
    const cross = (ix - px) * (ey - py) - (iy - py) * (ex - px);
    if (Math.abs(cross) <= 1e-9 * Math.hypot(ix - px, iy - py) * Math.hypot(ex - px, ey - py)) {
      // collinear: a straight line to the end point; with the intermediate point outside, two
      // lines from both points away from each other to the limits of the window (TRM 20-17)
      if (gl.down && !gl.pm && (ix - px) * (ex - ix) + (iy - py) * (ey - iy) < -1e-9) {
        const { fw, fh } = frameUnits(this.s.pf);
        // in plotter units, like the size of the frame
        const [sy, ty] = [py / ky, ey / ky];
        const far = (2 * (fw + fh + Math.hypot(px, sy) + Math.hypot(ex, ty))) / Math.hypot(ex - px, ty - sy);
        const dx = (ex - px) * far;
        const dy = (ty - sy) * far;
        this.#moveTo(px - dx, sy - dy, true);
        this.#moveTo(ex + dx, ty + dy, false);
      }
      this.#moveTo(ex, ey / ky, gl.down);
      return;
    }
    const p2 = px * px + py * py;
    const i2 = ix * ix + iy * iy;
    const e2 = ex * ex + ey * ey;
    const cx = (p2 * (iy - ey) + i2 * (ey - py) + e2 * (py - iy)) / d;
    const cy = (p2 * (ex - ix) + i2 * (px - ex) + e2 * (ix - px)) / d;
    const r = Math.hypot(px - cx, py - cy);
    const ang = (x, y) => (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
    const a0 = ang(px, py);
    const norm = (v) => ((v % 360) + 360) % 360;
    const toI = norm(ang(ix, iy) - a0);
    const toE = norm(ang(ex, ey) - a0);
    const sweep = toI <= toE ? toE : toE - 360; // counter-clockwise if the intermediate point lies on the way
    const pts = arcPoints(cx, cy, r, a0, sweep, a[4] ?? 5);
    for (let i = 2; i < pts.length - 2; i += 2) this.#moveTo(pts[i], pts[i + 1] / ky, gl.down);
    this.#moveTo(ex, ey / ky, gl.down);
  }

  /**
   * BZ / BR (TRM 20-19, 20-22): cubic Bézier curves, three points each.
   * @param {number[]} a Control points.
   * @param {boolean} abs Absolute points.
   * @returns {void}
   */
  #bezier(a, abs) {
    const gl = this.gl;
    if (a.length >= 6) this.#startCurve();
    for (let i = 0; i + 5 < a.length; i += 6) {
      const [px, py] = gl.pen;
      const c = [px, py];
      for (let k = 0; k < 6; k += 2) {
        if (abs) c.push(...this.#toPlu(a[i + k], a[i + k + 1]));
        else {
          const [dx, dy] = this.#deltaToPlu(a[i + k], a[i + k + 1]);
          c.push(px + dx, py + dy);
        }
      }
      const len = Math.hypot(c[2] - c[0], c[3] - c[1]) + Math.hypot(c[4] - c[2], c[5] - c[3]) + Math.hypot(c[6] - c[4], c[7] - c[5]);
      const steps = Math.max(4, Math.min(100, Math.ceil(Math.sqrt(len * this.#dotsPerPlu()))));
      const pts = bezierPoints(c, steps);
      for (let k = 0; k < pts.length; k += 2) this.#moveTo(pts[k], pts[k + 1], gl.down);
    }
  }

  /**
   * CI (TRM 20-25): a circle around the pen; in polygon mode it becomes a subpolygon.
   * @param {number[]} a Radius, chord angle.
   * @returns {void}
   */
  #circle(a) {
    if (!a.length) return;
    const gl = this.gl;
    // closing an open subpolygon moves the pen and so the circle (TRM 21-14)
    if (gl.pm) this.#closeSubpolygon();
    const [cx, cy] = gl.pen;
    // a negative radius starts at 180° (TRM 20-28)
    const pts = this.#arcPlu(cx, cy, Math.abs(a[0]), a[0] < 0 ? 180 : 0, 360, a[1]);
    pts.length -= 2;
    if (gl.pm) {
      gl.pm.polys.push(allDown(pts));
      return;
    }
    this.#strokeShape(pts, true);
  }

  // ---------------------------------------------------------------- polygons

  /**
   * PM (TRM 21-34): 0 starts the polygon buffer at the pen, 1 closes a subpolygon, 2 closes the
   * buffer.
   * @param {number} v Mode.
   * @returns {void}
   */
  #polygonMode(v) {
    const gl = this.gl;
    if (v === 0) {
      gl.pm = { polys: [], cur: { pts: gl.pen.slice(), down: [] } };
      gl.savedPm = null;
    } else if (v !== 1 && v !== 2) this.#outOfRange('PM', [v]);
    else if (gl.pm) {
      this.#closeSubpolygon();
      if (v === 2) {
        gl.savedPm = gl.pm.polys;
        gl.pm = null;
      }
    }
  }

  /**
   * Closes the subpolygon being defined (TRM 21-14, 21-36): its last point is joined to the first
   * one, and the pen is there afterwards. The line is drawn by EP if the pen is down now, at PM1,
   * PM2 or CI (the manual does not say; source: 'oracle'), so `PU;PM2` leaves it out.
   * @returns {void}
   */
  #closeSubpolygon() {
    const pm = this.gl.pm;
    const cur = pm.cur;
    pm.cur = null;
    if (!cur || cur.pts.length < 4) return;
    const { pts, down } = cur;
    if (pts[0] === pts[pts.length - 2] && pts[1] === pts[pts.length - 1] && pts.length > 4) pts.length -= 2;
    else down.push(this.gl.down);
    this.gl.pen = [pts[0], pts[1]];
    pm.polys.push({ pts, down });
  }

  /**
   * FP (TRM 21-31): fills the polygon buffer.
   * @param {'nonzero'|'evenodd'} rule Fill rule (FP 0 even-odd, FP 1 non-zero).
   * @returns {void}
   */
  #fillBuffer(rule) {
    const polys = (this.gl.savedPm ?? []).map((p) => p.pts).filter((p) => p.length >= 6);
    if (polys.length) this.#fill(polys, rule);
  }

  /**
   * EP (TRM 21-21): draws the outline of the polygon buffer between the points defined with the
   * pen down.
   * @returns {void}
   */
  #edgeBuffer() {
    for (const { pts, down } of this.gl.savedPm ?? []) {
      const first = down.indexOf(false);
      if (first < 0) {
        this.#strokeShape(pts, true);
        continue;
      }
      // the runs of drawn edges, beginning after one that is not drawn
      const n = down.length;
      let run = null;
      for (let k = 1; k <= n; k++) {
        const i = (first + k) % n;
        const j = (i + 1) % n;
        if (down[i]) (run ??= [pts[2 * i], pts[2 * i + 1]]).push(pts[2 * j], pts[2 * j + 1]);
        else if (run) {
          this.#strokeShape(run, false);
          run = null;
        }
      }
    }
  }

  /**
   * Draws a rectangle or wedge, which replaces the contents of the polygon buffer (TRM 21-2).
   * @param {number[]} pts Outline (plotter units).
   * @param {boolean} filled Fill or outline.
   * @returns {void}
   */
  #drawPolygon(pts, filled) {
    this.gl.savedPm = [allDown(pts)];
    if (filled) this.#fill([pts], 'nonzero');
    else this.#strokeShape(pts, true);
  }

  /**
   * RA, RR, EA, ER (TRM 21-17 … 21-42): rectangle from the pen to a corner; the pen does not move.
   * @param {number[]} a Corner.
   * @param {boolean} abs Absolute corner.
   * @param {boolean} filled Fill (RA, RR) or outline (EA, ER).
   * @returns {void}
   */
  #rectangle(a, abs, filled) {
    if (a.length < 2) return;
    const gl = this.gl;
    const [px, py] = gl.pen;
    let x;
    let y;
    if (abs) [x, y] = this.#toPlu(a[0], a[1]);
    else {
      const [dx, dy] = this.#deltaToPlu(a[0], a[1]);
      x = px + dx;
      y = py + dy;
    }
    this.#drawPolygon([px, py, x, py, x, y, px, y], filled);
  }

  /**
   * WG, EW (TRM 21-45, 21-27): a wedge (pie slice) around the pen.
   * @param {number[]} a Radius, start angle, sweep, chord angle.
   * @param {boolean} filled Fill (WG) or outline (EW).
   * @returns {void}
   */
  #wedge(a, filled) {
    if (a.length < 3) return;
    const gl = this.gl;
    const [cx, cy] = gl.pen;
    // sweeps beyond a full turn are a full turn (TRM 21-47)
    const sweep = Math.max(-360, Math.min(360, a[2]));
    const pts = this.#arcPlu(cx, cy, Math.abs(a[0]), a[1] + (a[0] < 0 ? 180 : 0), sweep, a[3]);
    const full = Math.abs(sweep) === 360;
    if (full) pts.length -= 2; // the end is the start
    this.#drawPolygon(full ? pts : [cx, cy, ...pts], filled);
  }

  // ---------------------------------------------------------------- attributes

  /**
   * FT (TRM 22-9): fill type and its parameters; options left out keep the values given before
   * for this type, or its defaults.
   * @param {number[]} a Type, option 1, option 2.
   * @returns {void}
   */
  #fillType(a) {
    const type = int(a[0] ?? 1);
    if (![1, 2, 3, 4, 10, 11, 21, 22].includes(type)) {
      this.#outOfRange('FT', a);
      return;
    }
    const gl = this.gl;
    if (!a.length) gl.ftOptions = {};
    const last = gl.ftOptions[type] ?? FILL_DEFAULTS[type] ?? [0, 0];
    const options = [a[1] ?? last[0], a[2] ?? last[1]];
    gl.ftOptions[type] = options;
    gl.ft = { type, a: options[0], b: options[1] };
  }

  /**
   * SV (TRM 22-39): screening of lines; options left out keep the values given before for the
   * type, or its defaults.
   * @param {number[]} a Type, option 1, option 2.
   * @returns {void}
   */
  #screenedVectors(a) {
    const type = int(a[0] ?? 0);
    if (![0, 1, 2, 21, 22].includes(type)) {
      this.#outOfRange('SV', a);
      return;
    }
    const gl = this.gl;
    const last = gl.svOptions[type] ?? SCREEN_DEFAULTS[type] ?? [0, 0];
    const options = [a[1] ?? last[0], a[2] ?? last[1]];
    gl.svOptions[type] = options;
    gl.sv = { type, a: options[0], b: options[1] };
  }

  /**
   * LA (TRM 22-15): pairs of kind and value (1 line ends, 2 joins, 3 miter limit);
   * pairs out of range are ignored.
   * @param {number[]} a Parameters.
   * @returns {void}
   */
  #lineAttributes(a) {
    const la = this.gl.la;
    if (!a.length) {
      this.gl.la = { cap: 1, join: 1, miter: 5 };
      return;
    }
    for (let i = 0; i + 1 < a.length; i += 2) {
      const kind = int(a[i]);
      const v = int(a[i + 1]);
      if (kind === 3) la.miter = Math.max(1, a[i + 1]);
      else if ((kind === 1 && v >= 1 && v <= 4) || (kind === 2 && v >= 1 && v <= 6)) la[kind === 1 ? 'cap' : 'join'] = v;
      else this.#outOfRange('LA', a);
    }
  }

  /**
   * LT (TRM 22-22): line type, pattern length and mode; LT without parameters is a solid line,
   * LT99 the line type used before.
   * @param {number[]} a Parameters.
   * @returns {void}
   */
  #lineType(a) {
    const gl = this.gl;
    if (!a.length) {
      if (gl.lt.type !== null) gl.ltPrev = { ...gl.lt };
      gl.lt = { type: null, len: gl.lt.len, mode: gl.lt.mode };
      return;
    }
    if (a[0] === 99) {
      if (gl.lt.type === null) gl.lt = { ...gl.ltPrev };
      return;
    }
    const type = int(a[0]);
    // length and mode left out keep their last values; others out of range leave the instruction
    // ignored (TRM 22-26)
    const mode = a.length >= 3 ? int(a[2]) : gl.lt.mode;
    if (Math.abs(type) > 8 || a[1] <= 0 || (mode !== 0 && mode !== 1)) {
      this.#outOfRange('LT', a);
      return;
    }
    gl.lt = { type, len: a[1] ?? gl.lt.len, mode };
  }

  /**
   * UL (TRM 22-44): user-defined line type (gaps and dashes in percent of the pattern); index 1–8,
   * no negative gaps and a sum above 0, otherwise the instruction is ignored.
   * @param {number[]} a Index and lengths.
   * @returns {void}
   */
  #userLineType(a) {
    const gl = this.gl;
    if (!a.length) {
      gl.ul = {};
      return;
    }
    const idx = Math.abs(int(a[0]));
    const parts = a.slice(1);
    const total = parts.reduce((x, y) => x + y, 0);
    if (idx < 1 || idx > 8 || parts.some((v) => v < 0) || (parts.length && !(total > 0))) {
      this.#outOfRange('UL', a);
      return;
    }
    if (a.length === 1) {
      delete gl.ul[idx];
      return;
    }
    gl.ul[idx] = parts.map((v) => (v * 100) / total);
  }

  /**
   * PW (TRM 22-29): width for one pen or all pens. A pen number that is not in the palette leaves
   * the instruction ignored (TRM 22-30, for the two pens of a black and white printer); unlike
   * the pen numbers of SP it does not wrap around.
   * @param {number[]} a Width, pen.
   * @returns {void}
   */
  #penWidth(a) {
    const gl = this.gl;
    const w = a.length ? Math.max(0, a[0]) : (gl.wu ? DEFAULT_WIDTH_REL : DEFAULT_WIDTH_MM);
    if (a.length >= 2) {
      const pen = int(a[1]);
      if (pen >= 0 && pen < this.s.palette.colors.length) gl.pw.pens[pen] = w;
      else this.#outOfRange('PW', a);
    } else gl.pw = { all: w, pens: {} };
  }

  /**
   * RF (TRM 22-32): raster fill pattern; only its density is kept. With an index only, or
   * without parameters, this pattern or all patterns are solid again.
   * @param {number[]} a Index, width, height, pen numbers.
   * @returns {void}
   */
  #rasterFill(a) {
    if (!a.length) this.gl.rf = {};
    else if (a.length === 1) delete this.gl.rf[int(a[0])];
    if (a.length < 3) return;
    const n = int(a[1]) * int(a[2]);
    const pens = a.slice(3, 3 + n);
    const on = pens.filter((p) => p !== 0).length;
    this.gl.rf[int(a[0])] = n > 0 ? on / n : 1;
  }

  // ---------------------------------------------------------------- palette

  /**
   * Replaces the active palette (keeps the palette ID, like the PCL palette commands).
   * @param {object} p Palette.
   * @returns {void}
   */
  #setPalette(p) {
    this.s.palette = p;
  }

  /**
   * True if the current palette cannot be changed: NP, PC and CR are ignored with a palette of
   * Simple Color or of a reset (IG 14-29, 17-16) until IN or BP starts HP-GL/2 color.
   * @param {string} op Mnemonic.
   * @returns {boolean} Locked.
   */
  #locked(op) {
    const p = this.s.palette;
    if (!p.simple || p.unlocked) return false;
    this.interp.report('hpglUnsupported', `HP-GL/2 ${op} is ignored: the palette of Simple Color or a reset cannot be changed without IN or BP`, this.at, {
      key: `gllock${op}`, params: { command: op },
    });
    return true;
  }

  /**
   * The palette NP and PC change: the black-and-white one kept by IN is replaced by the default
   * HP-GL/2 palette first, since a job that programs pens draws in color.
   * @returns {object} Palette.
   */
  #programmable() {
    if (this.s.palette.simple) this.#setPalette(hpglPalette(8));
    return this.s.palette;
  }

  /**
   * NP (PCL 5 Color TRM 7-16): number of pens (power of two); less than 2 is ignored.
   * @param {number} n Pens.
   * @returns {void}
   */
  #numberOfPens(n) {
    if (n < 2) {
      this.#outOfRange('NP', [n]);
      return;
    }
    if (this.#locked('NP')) return;
    const p = this.#programmable();
    let size = 2;
    while (size < n && size < 256) size *= 2;
    const old = p.colors;
    // the palette keeps its color space, encoding and references (a CID palette too); new pens
    // of a CID palette are black (IG 17-16), those of an HP-GL/2 palette get its default colors
    const colors = p.spaceCode === undefined ? hpglPalette(size).colors : Array.from({ length: size }, () => [0, 0, 0]);
    for (let i = 0; i < Math.min(old.length, size); i++) colors[i] = old[i].slice();
    this.#setPalette({ ...p, colors, bitsPerIndex: Math.max(1, Math.round(Math.log2(size))) });
    // pens that are gone lose their width, and a selected one becomes a pen of the new palette
    // as SP does (Color TRM 7-17)
    const { gl } = this;
    for (const pen of Object.keys(gl.pw.pens)) if (Number(pen) >= size) delete gl.pw.pens[pen];
    if (gl.sp !== null) gl.sp = wrapPen(gl.sp, size);
  }

  /**
   * PC: color of a pen (in the color range CR); PC without color restores the default. A color
   * needs all three primaries (Color TRM 7-14).
   * @param {number[]} a Pen, red, green, blue.
   * @returns {void}
   */
  #programPen(a) {
    if (this.#locked('PC')) return;
    const p = this.#programmable();
    // the default colors of the palette: those of its CID or of HP-GL/2
    const defaults = (n) => (p.spaceCode === undefined ? hpglPalette(Math.max(8, n)).colors : defaultCidPalette(p.spaceCode, Math.max(p.bitsPerIndex ?? 1, Math.ceil(Math.log2(n)))));
    if (!a.length) {
      const d = defaults(p.colors.length);
      p.colors = p.colors.map((_, i) => (d[i] ?? [0, 0, 0]).slice());
      return;
    }
    const pen = int(a[0]);
    if (pen < 0 || pen >= p.colors.length) return;
    if (a.length === 2 || a.length === 3) {
      this.#outOfRange('PC', a);
      return;
    }
    if (a.length === 1) {
      p.colors[pen] = (defaults(pen + 1)[pen] ?? [0, 0, 0]).slice();
      return;
    }
    // in the color range of the palette (CR or the references of its CID)
    p.colors[pen] = penToRGB(p, [a[1], a[2], a[3]]);
  }

  // ---------------------------------------------------------------- labels

  /**
   * SD / AD (TRM 23-68, 23-18): pairs of kind and value. The definition applies again instead of
   * a font selected by ID (FI, FN) unless only the size of that font changes.
   * @param {'sd'|'ad'} which Font definition to change.
   * @param {'fi'|'fn'} id Font ID that goes with it.
   * @param {number[]} a Parameters.
   * @returns {void}
   */
  #fontDefinition(which, id, a) {
    const L = this.gl.label;
    const def = L[which];
    L.size = null; // a font definition sets the size again (TRM 23-8)
    const fields = { 1: 'symbolSet', 2: 'spacing', 3: 'pitch', 4: 'height', 5: 'style', 6: 'weight', 7: 'typeface' };
    if (!a.length) {
      L[which] = defaultFontDef();
      L[id] = null;
      return;
    }
    for (let i = 0; i + 1 < a.length; i += 2) {
      const f = fields[int(a[i])];
      if (f) def[f] = a[i + 1];
      if (f && f !== 'pitch' && f !== 'height') L[id] = null;
    }
  }

  /**
   * The font and size of label characters now.
   * @param {boolean} [alt] Alternate font instead of the standard one (default: the selected one).
   * @returns {{font: object|null, stick: boolean, emDots: number, emWidth: number, xScale: number,
   *   advance: number|null, lineDots: number, capDots: number, offset: number}} Font (outline
   *   source), em size upwards and along the label in device dots and their ratio, fixed advance
   *   (or null for proportional fonts), line spacing, cap height and offset of LO 11–19.
   */
  #labelFont(alt = this.gl.label.alt) {
    const gl = this.gl;
    const L = gl.label;
    const def = alt ? L.ad : L.sd;
    const dpi = this.interp.dpi * this.#frameScale();
    const font = this.interp.hpglFont(alt ? L.fn : L.fi, def, this.at);
    const fixed = font ? font.fixed : def.spacing === 0;
    let emDots = (Math.max(0.25, def.height) / 72) * dpi;
    let advance = fixed ? dpi / Math.max(0.1, def.pitch) : null;
    let emWidth = emDots; // em size along the label, finite also for a height of 0 (SI1,0)
    let lineDots = emDots * 1.2;
    const size = L.size;
    if (size) {
      // SI (cm) or SR (percent of P2 − P1): nominal character width and cap height (TRM 23-74)
      let w;
      let h;
      if (size.rel) {
        const dpp = this.#dotsPerPlu();
        w = (size.w / 100) * Math.abs(gl.p2[0] - gl.p1[0]) * dpp;
        h = (size.h / 100) * Math.abs(gl.p2[1] - gl.p1[1]) * dpp;
      } else {
        w = (size.w / 2.54) * dpi;
        h = (size.h / 2.54) * dpi;
      }
      emDots = Math.abs(h) / 0.7;
      // the character cell is 1.5 character widths wide and 2 cap heights high (Stick font)
      advance = Math.abs(w) * 1.5;
      emWidth = advance / 0.6;
      lineDots = Math.abs(h) * 2;
      if (!fixed) advance = null;
    } else if (fixed && font?.ttf) {
      const ttf = font.ttf;
      const upem = ttf.unitsPerEm || 2048;
      const g = this.#glyphIndex(font, 0x20) || this.#glyphIndex(font, 0x4d);
      const natural = ((ttf.advance(g) || upem * 0.6) / upem) * emDots;
      emWidth = emDots * (advance / natural);
    }
    // offset of LO 11–19 (TRM 23-62): 0.25 of the point size, 16 of 48 grid units (Stick font)
    const id = alt ? L.fn : L.fi;
    const stick = def.typeface === 48 && (id === null || !this.interp.labelFontId(id, this.at));
    return {
      font, stick, emDots, emWidth, xScale: emDots > 0 ? emWidth / emDots : 1, advance, lineDots,
      capDots: emDots * 0.7, offset: emDots * (stick ? 1 / 3 : 0.25),
    };
  }

  /**
   * Unit vectors of the label direction and of "up" in device dots (TRM 23-29, DI/DR).
   * @returns {{ux: number, uy: number, vx: number, vy: number}} Baseline (u) and up (v).
   */
  #labelAxes() {
    const gl = this.gl;
    const d = gl.label.dir;
    let run = d.run;
    let rise = d.rise;
    if (d.rel) {
      run *= (gl.p2[0] - gl.p1[0]) / 100;
      rise *= (gl.p2[1] - gl.p1[1]) / 100;
    }
    if (gl.label.sb && (run || rise)) {
      // SB1: bitmap characters print only in orthogonal directions (TRM 23-67)
      // the nearest perpendicular; a bisected angle rounds down (45° to 0°, TRM 23-31)
      const q = Math.ceil(Math.atan2(rise, run) / (Math.PI / 2) - 0.5 - 1e-9);
      run = Math.round(Math.cos((q * Math.PI) / 2));
      rise = Math.round(Math.sin((q * Math.PI) / 2));
    }
    const len = Math.hypot(run, rise) || 1;
    run /= len;
    rise /= len;
    const [ox, oy] = this.#device(0, 0);
    const [bx, by] = this.#device(run * 1000, rise * 1000);
    const [cx, cy] = this.#device(-rise * 1000, run * 1000);
    const lu = Math.hypot(bx - ox, by - oy) || 1;
    const lv = Math.hypot(cx - ox, cy - oy) || 1;
    // negative SI/SR sizes (and P1 right of or above P2 with SR) mirror labels right to left and
    // top to bottom; bitmap fonts (SB1) are not mirrored (TRM 23-73 … 23-76)
    let mu = 1;
    let mv = 1;
    const size = gl.label.size;
    if (size && !gl.label.sb) {
      mu = size.w < 0 ? -1 : 1;
      mv = size.h < 0 ? -1 : 1;
      if (size.rel) {
        if (gl.p2[0] < gl.p1[0]) mu = -mu;
        if (gl.p2[1] < gl.p1[1]) mv = -mv;
      }
    }
    return { ux: (mu * (bx - ox)) / lu, uy: (mu * (by - oy)) / lu, vx: (mv * (cx - ox)) / lv, vy: (mv * (cy - oy)) / lv };
  }

  /**
   * Device dots to plotter units along a device vector (for moving the pen after a label).
   * @param {number} dx Device x.
   * @param {number} dy Device y.
   * @returns {[number, number]} Plotter unit increment.
   */
  #deviceDeltaToPlu(dx, dy) {
    const [ox, oy] = this.#device(0, 0);
    const [ax, ay] = this.#device(1000, 0);
    const [bx, by] = this.#device(0, 1000);
    // solve [ax-ox bx-ox; ay-oy by-oy] · [p q] = [dx dy] (scaled by 1000)
    const m00 = (ax - ox) / 1000;
    const m01 = (bx - ox) / 1000;
    const m10 = (ay - oy) / 1000;
    const m11 = (by - oy) / 1000;
    const det = m00 * m11 - m01 * m10 || 1;
    return [(dx * m11 - dy * m01) / det, (m00 * dy - m10 * dx) / det];
  }

  /**
   * LB (TRM 23-59): prints a label at the pen with the current font, size, direction, slant
   * and label origin; control codes CR, LF, BS, SO, SI work unless TD 1 is set. The pen moves
   * to the end of the label. CR takes it back to the carriage return point and LF one line on,
   * together with that point (TRM 23-5, 23-25); every part between them is placed by the label
   * origin like a label of its own (TRM 23-63). SO and SI change the font from the next
   * character on.
   * @param {number[]} text Byte codes.
   * @returns {void}
   */
  #label(text) {
    const gl = this.gl;
    const L = gl.label;
    L.crPoint ??= gl.pen.slice();
    let ax = this.#labelAxes();
    const draw = !this.interp.indexing && !this.interp.textOnly && gl.sp !== null;
    const out = { fill: [], edge: [] };
    let fonts = {};
    const font = () => (fonts[L.alt] ??= this.#labelFont());
    const size = font().emDots;
    let part = [];
    const flush = () => {
      if (part.length) this.#labelPart(part, ax, draw ? out : null);
      part = [];
    };
    for (const c of text) {
      if (L.td !== 0 || c >= 0x20 || c === 0x08) part.push({ c, f: font() });
      else if (c === 0x0d) {
        flush();
        gl.pen = L.crPoint.slice();
      } else if (c === 0x0a) {
        flush();
        const { N, lineStep } = this.#textPathSteps(font());
        this.#movePen(ax, N[0] * lineStep, N[1] * lineStep, true);
      } else if (c === 0x0e || c === 0x0f) {
        L.alt = c === 0x0e;
        if (L.size) {
          // the size of SD or AD counts again (TRM 23-8), and with it labels are not mirrored
          const mirrored = ax;
          L.size = null;
          fonts = {};
          const next = this.#labelAxes();
          if (next.ux !== mirrored.ux || next.uy !== mirrored.uy || next.vx !== mirrored.vx || next.vy !== mirrored.vy) flush();
          ax = next;
        }
      }
    }
    flush();
    // nothing is drawn without a pen (TRM 22-38); TD 1 prints the control codes too (TRM 23-86)
    if (gl.sp !== null && text.some((c) => (L.td !== 0 ? c !== 0x20 : c > 0x20))) this.interp.marked = true;
    // CF (TRM 23-20): 2 and 3 fill with the current fill type; the edges have a pen of their own
    const minW = Math.max(1, size / 20);
    if (out.fill.length) this.#emit(out.fill, 'nonzero', this.#paint(this.#penColor(gl.sp ?? 0), L.cf.mode >= 2 ? this.#fillDensity() : 1), minW);
    if (out.edge.length) this.#emit(out.edge, 'nonzero', this.#paint(this.#penColor(L.cf.pen ?? gl.sp ?? 0), 1), Math.max(1, size * EDGE_WIDTH));
  }

  /**
   * Moves the pen by a distance in label coordinates.
   * @param {object} ax Label axes (from #labelAxes).
   * @param {number} du Distance along the label direction (device dots).
   * @param {number} dv Distance upwards.
   * @param {boolean} [crPoint] Move the carriage return point too.
   * @returns {void}
   */
  #movePen(ax, du, dv, crPoint = false) {
    const gl = this.gl;
    const [dx, dy] = this.#deviceDeltaToPlu(ax.ux * du + ax.vx * dv, ax.uy * du + ax.vy * dv);
    gl.pen = [gl.pen[0] + dx, gl.pen[1] + dy];
    if (crPoint) gl.label.crPoint = [gl.label.crPoint[0] + dx, gl.label.crPoint[1] + dy];
  }

  /**
   * Advance of a label character without extra space.
   * @param {object} f Label font (from #labelFont).
   * @param {number} c Code.
   * @returns {number} Advance in device dots.
   */
  #labelAdvance(f, c) {
    if (f.advance !== null) return f.advance;
    const ttf = f.font?.ttf;
    if (!ttf) return f.emWidth * 0.5;
    return ((ttf.advance(this.#glyphIndex(f.font, c)) || 0) / (ttf.unitsPerEm || 2048)) * f.emWidth;
  }

  /**
   * Places a part of a label without CR and LF at the pen and moves the pen to its end.
   * @param {{c: number, f: object}[]} part Characters (and backspaces) with their label fonts.
   * @param {object} ax Label axes (from #labelAxes).
   * @param {{fill: number[][], edge: number[][]}|null} out Receives the outlines to fill and
   *   the edges (CF), or null when nothing is drawn.
   * @returns {void}
   */
  #labelPart(part, ax, out) {
    const gl = this.gl;
    const L = gl.label;
    const path = L.dv & 3;
    const { f } = part[0];
    const { T, vertical } = this.#textPathSteps(f);
    const extraOf = (q) => (L.es[0] || 0) * (q.f.advance ?? q.f.emDots * 0.6);
    const stepOf = (q) => this.#textPathSteps(q.f).step(this.#labelAdvance(q.f, q.c) + extraOf(q));
    // places of the characters in label coordinates from the start of the part; on the leftward
    // path each character begins left of the one before
    const placed = [];
    let su = 0;
    let sv = 0;
    // extent of the characters: cells from the baseline to the cap height
    const { capDots } = f;
    let [u0, u1, v0, v1] = [0, 0, 0, vertical ? -Infinity : capDots];
    if (vertical) v0 = Infinity;
    for (const q of part) {
      if (q.c === 0x08 && L.td === 0) {
        const back = vertical ? stepOf({ c: 0x20, f: q.f }) : this.#labelAdvance(q.f, 0x20);
        su -= T[0] * back;
        sv -= T[1] * back;
        continue;
      }
      const step = stepOf(q);
      if (path === 2) su -= step;
      const adv = this.#labelAdvance(q.f, q.c) + extraOf(q);
      placed.push({ c: q.c, f: q.f, u: su, v: sv, adv });
      u0 = Math.min(u0, su);
      u1 = Math.max(u1, su + adv);
      if (vertical) {
        v0 = Math.min(v0, sv);
        v1 = Math.max(v1, sv + capDots);
      }
      if (path !== 2) {
        su += T[0] * step;
        sv += T[1] * step;
      }
    }
    if (!placed.length) [v0, v1] = [0, 0];
    // label origin (TRM 23-62): 1-3 put the left side of the label at the pen, 4-6 its centre and
    // 7-9 its right side, each with the bottom, middle or top, whatever the text path is (that is
    // how labels go on after each other, TRM table 23-35); 21 is the origin of PCL text, the
    // baseline on the left
    const lo = L.lo;
    const base = lo === 21 ? 1 : lo % 10;
    const col = Math.floor((base - 1) / 3); // 0 left, 1 centre, 2 right
    const row = (base - 1) % 3; // 0 bottom, 1 middle, 2 top
    let du = -[u0, (u0 + u1) / 2, u1][col];
    let dv = -[v0, (v0 + v1) / 2, v1][row];
    if (lo > 10 && lo < 20) {
      // offset origins: away from the pen
      if (col === 0) du += f.offset;
      if (col === 2) du -= f.offset;
      if (row === 0) dv += f.offset;
      if (row === 2) dv -= f.offset;
    }
    const [px, py] = this.#device(gl.pen[0], gl.pen[1]);
    const ox = px + ax.ux * du + ax.vx * dv;
    const oy = py + ax.uy * du + ax.vy * dv;
    // page text runs along the label's baseline: positions in its own frame, so a rotated
    // label stays one line, and characters outside the window are not text of the page
    const note = this.interp.textOnly && gl.sp !== null;
    const win = note ? this.#clip() : null;
    const ulen = Math.hypot(ax.ux, ax.uy) || 1;
    const bx = ax.ux / ulen;
    const by = ax.uy / ulen;
    for (const q of placed) {
      const x = ox + ax.ux * q.u + ax.vx * q.v;
      const y = oy + ax.uy * q.u + ax.vy * q.v;
      if (out && q.c !== 0x20) this.#labelGlyph(q.f, q.c, x, y, ax, out);
      if (!win) continue;
      // the label is text of the page (search, FR-070)
      const ex = x + ax.ux * q.adv;
      const ey = y + ax.uy * q.adv;
      const cap = q.f.capDots;
      const xs = [x, ex, x + ax.vx * cap, ex + ax.vx * cap];
      const ys = [y, ey, y + ax.vy * cap, ey + ax.vy * cap];
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      if (box[2] <= win[0] || box[0] >= win[2] || box[3] <= win[1] || box[1] >= win[3]) continue;
      this.interp.noteLabelChar(q.f.font, q.c, box, x * bx + y * by, y * bx - x * by, q.adv * ulen, cap);
    }
    // the pen moves to the next character position where a following label continues this one;
    // with the other origins it stays where it was (TRM 23-65, table 23-35)
    if ([col === 0, row === 2, col === 2, row === 0][path]) this.#movePen(ax, su, sv);
  }

  /**
   * Text path and line feed directions (DV, TRM 23-46) as unit steps in label coordinates (u
   * along the label direction, v up): characters stay upright, only their places change; a
   * vertical path steps by character cell heights and feeds lines by cell widths.
   * @param {object} f Label font (from #labelFont).
   * @returns {{T: number[], N: number[], vertical: boolean, lineStep: number, step: (adv: number) => number}}
   *   Path direction, line feed direction, line feed distance and the step of a character with a
   *   horizontal advance.
   */
  #textPathSteps(f) {
    const L = this.gl.label;
    const es = L.es;
    const path = L.dv & 3;
    const vertical = path === 1 || path === 3;
    const T = [[1, 0], [0, -1], [-1, 0], [0, 1]][path];
    const N = L.dvLine ? [-T[1], T[0]] : [T[1], -T[0]];
    const cellW = f.advance ?? f.emDots * 0.9;
    const lineStep = vertical ? cellW * (1 + (es[1] || 0)) : f.lineDots * (1 + (es[1] || 0));
    const step = (adv) => (vertical ? f.lineDots * (1 + (es[0] || 0)) : adv);
    return { T, N, vertical, lineStep, step };
  }

  /**
   * Glyph index of a label character through the font's symbol set.
   * @param {object} font Label font.
   * @param {number} c Code.
   * @returns {number} Glyph index.
   */
  #glyphIndex(font, c) {
    if (font.gid) return font.gid(c, this.interp.resourceOffset(this.at)) || 0;
    const cp = font.unicode ? font.unicode[c] : c;
    if (cp === undefined || cp === 0xffff) return 0;
    return font.ttf.glyphIndex(cp);
  }

  /**
   * Adds one character of a label to the outlines to fill and to the edges (CF, TRM 23-20).
   * @param {object} f Label font (from #labelFont).
   * @param {number} c Code.
   * @param {number} x Character origin x (device).
   * @param {number} y Character origin y (device).
   * @param {{ux: number, uy: number, vx: number, vy: number}} ax Axes.
   * @param {{fill: number[][], edge: number[][]}} out Output.
   * @returns {void}
   */
  #labelGlyph(f, c, x, y, ax, out) {
    const { mode, pen } = this.gl.label.cf;
    const polys = [];
    this.#glyphPolys(f, c, x, y, ax, polys);
    if (mode !== 1) out.fill.push(...polys);
    if (mode === 2 || pen === 0) return;
    // Stick characters and, with SB1, all others have no edge (TRM 23-20, 23-67): with mode 1
    // they are filled with the edge pen
    if (f.stick || this.gl.label.sb) {
      if (mode === 1) out.edge.push(...polys);
      return;
    }
    // labels are drawn with rounded ends and joins (TRM 22-17)
    for (const p of polys) out.edge.push(...strokePolyline(p, Math.max(1, f.emDots * EDGE_WIDTH), { cap: 4, join: 4, miter: 5 }, true));
  }

  /**
   * Adds the outline of one character as device polygons.
   * @param {object} f Label font (from #labelFont).
   * @param {number} c Code.
   * @param {number} x Character origin x (device).
   * @param {number} y Character origin y (device).
   * @param {{ux: number, uy: number, vx: number, vy: number}} ax Axes.
   * @param {number[][]} polys Output.
   * @returns {void}
   */
  #glyphPolys(f, c, x, y, ax, polys) {
    // of a downloaded font the glyphs it has here
    const ttf = f.font?.ttfAt?.(this.interp.resourceOffset(this.at)) ?? f.font?.ttf;
    if (!ttf || !f.emDots) return; // a height of 0 leaves nothing to draw
    const g = this.#glyphIndex(f.font, c);
    if (!g) return;
    const upem = ttf.unitsPerEm || 2048;
    const sc = f.emDots / upem;
    // SB1: every font keeps the limits of bitmap fonts, which are not slanted (TRM 23-67)
    const slant = this.gl.label.sb ? 0 : this.gl.label.slant;
    for (const p of outlinePolygons(ttf.outline(g), sc * f.xScale, sc)) {
      const q = new Array(p.length);
      for (let i = 0; i < p.length; i += 2) {
        const u = p[i] + slant * p[i + 1];
        const v = p[i + 1];
        q[i] = x + ax.ux * u + ax.vx * v;
        q[i + 1] = y + ax.uy * u + ax.vy * v;
      }
      polys.push(q);
    }
  }

  /**
   * CP (TRM 23-24): moves the pen by character cells, or to the next line without parameters.
   * @param {number[]} a Spaces, lines.
   * @returns {void}
   */
  #characterPlot(a) {
    const gl = this.gl;
    const f = this.#labelFont();
    const ax = this.#labelAxes();
    // spaces move along the text path, lines against the line feed direction (DV, TRM 23-46)
    const { T, N, lineStep, step } = this.#textPathSteps(f);
    gl.label.crPoint ??= gl.pen.slice();
    if (a.length === 1) {
      this.#outOfRange('CP', a); // neither parameter has a default (TRM 23-24)
      return;
    }
    if (!a.length) {
      // carriage return and line feed
      gl.pen = gl.label.crPoint.slice();
      this.#movePen(ax, N[0] * lineStep, N[1] * lineStep, true);
      return;
    }
    // a space has the width of the font's space with the extra space of ES (TRM 23-24); lines take
    // the carriage return point along (TRM 23-25)
    const sp = a[0] * step(this.#labelAdvance(f, 0x20) + (gl.label.es[0] || 0) * (f.advance ?? f.emDots * 0.6));
    this.#movePen(ax, T[0] * sp, T[1] * sp);
    if (a[1]) this.#movePen(ax, -N[0] * a[1] * lineStep, -N[1] * a[1] * lineStep, true);
  }

  /**
   * Symbol mode (TRM 22-35): the symbol is printed centred at every point of PA/PR/PU/PD.
   * @param {number[]} a Coordinates.
   * @param {boolean} abs Absolute.
   * @returns {void}
   */
  #symbolsAt(a, abs) {
    const gl = this.gl;
    const pts = [];
    let [x, y] = gl.pen;
    for (let i = 0; i + 1 < a.length; i += 2) {
      if (abs) [x, y] = this.#toPlu(a[i], a[i + 1]);
      else {
        const [dx, dy] = this.#deltaToPlu(a[i], a[i + 1]);
        x += dx;
        y += dy;
      }
      pts.push(x, y);
    }
    this.#symbolsAtPlu(pts);
  }

  /**
   * Draws the SM symbol centred on points given in plotter units; the pen stays where it is.
   * @param {number[]} pts x0, y0, x1, y1, … in plotter units.
   * @returns {void}
   */
  #symbolsAtPlu(pts) {
    const gl = this.gl;
    const L = gl.label;
    const saved = [gl.pen.slice(), L.lo, L.dv, L.crPoint];
    L.lo = 5;
    L.dv = 0; // one character: centred whatever the text path
    for (let i = 0; i + 1 < pts.length; i += 2) {
      gl.pen = [pts[i], pts[i + 1]];
      this.#label([gl.sm]);
    }
    [gl.pen, L.lo, L.dv, L.crPoint] = saved;
  }
}
