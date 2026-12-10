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
  DEFAULT_WIDTH_MM, DEFAULT_WIDTH_REL, DEFAULT_LINE_TYPES, createGlState, defaultValues,
  setDefaultScalingPoints, toRotation, fromRotation, toPage, fromPage, scaling, hpglPalette, frameUnits,
} from './state.js';
import { arcPoints, bezierPoints, dashPolyline, strokePolyline } from './geometry.js';
import { U } from '../pcl/state.js';
import { crossHatch, density } from '../color/patterns.js';
import { outlinePolygons } from '../fonts/truetype.js';

/** Instructions that are accepted without effect on a page image. */
const IGNORED = new Set(['CO', 'RP', 'BP', 'QL', 'PS', 'OI', 'OP', 'OW', 'OE', 'OS', 'OT', 'PP', 'EC', 'FR', 'NR', 'MG', 'VS', 'MT']);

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
  }

  /**
   * A page was ejected: the pen goes to the lower left corner of the frame (TRM 19-39).
   * @returns {void}
   */
  pageEjected() {
    this.line = null;
    const gl = this.gl;
    gl.pen = toRotation(gl.ro, 0, 0, this.s.pf);
    gl.pm = null;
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
    // a pen-down sequence ends with any instruction that does not continue it
    if (!(op === 'PD' || op === 'PA' || op === 'PR' || op === 'PE' || op === 'AA' || op === 'AR' || op === 'AT'
      || op === 'RT' || op === 'BZ' || op === 'BR' || op === 'CO')) this.#flushLine();
    switch (op) {
      // ---- configuration and status group (TRM 19)
      case 'IN': this.#initialize(); break;
      // a page advance in the HP-GL/2 personality only (ignored inside PCL 5, TRM 19-26)
      case 'PG': this.#flushLine(); this.interp.advancePage(this.at); break;
      case 'DF': defaultValues(gl); gl.label.crPoint = gl.pen.slice(); this.parser.term = 3; this.parser.printTerminator = false; break;
      case 'IP': this.#inputP1P2(a, false); break;
      case 'IR': this.#inputP1P2(a, true); break;
      case 'IW': this.#inputWindow(a); break;
      case 'RO': this.#rotate(a[0] ?? 0); break;
      case 'SC': this.#scale(a); break;
      // ---- vector group (TRM 20)
      case 'PU': gl.down = false; this.#plot(a, gl.abs); break;
      case 'PD': gl.down = true; this.#plot(a, gl.abs); break;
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
      case 'AC': gl.ac = a.length >= 2 ? [a[0], a[1]] : null; break;
      case 'FT': this.#fillType(a); break;
      case 'LA': this.#lineAttributes(a); break;
      case 'LT': this.#lineType(a); break;
      case 'UL': this.#userLineType(a); break;
      case 'PW': this.#penWidth(a); break;
      case 'WU': gl.wu = a[0] === 1 ? 1 : 0; gl.pw = { all: gl.wu ? DEFAULT_WIDTH_REL : DEFAULT_WIDTH_MM, pens: {} }; break;
      case 'SP': gl.sp = Math.max(0, Math.trunc(a[0] ?? 0)); break;
      case 'SV': gl.sv = { type: Math.trunc(a[0] ?? 0), a: a[1] ?? 0, b: a[2] ?? 0 }; break;
      case 'TR': gl.tr = a[0] === 0 ? 0 : 1; break;
      case 'RF': this.#rasterFill(a); break;
      case 'SM': gl.sm = ins.text ? ins.text[0] : null; break;
      // ---- palette (PCL 5 Color TRM, HP-GL/2 palette commands)
      case 'NP': this.#numberOfPens(a[0] ?? 8); break;
      case 'PC': this.#programPen(a); break;
      case 'CR': gl.cr = a.length >= 6 ? a.slice(0, 6) : [0, 255, 0, 255, 0, 255]; break;
      case 'MC': gl.mc = a[0] === 1 && a.length >= 2 ? Math.trunc(a[1]) & 255 : null; break;
      // ---- character group (TRM 23)
      case 'LB': this.#label(ins.text ?? []); break;
      case 'DT': gl.label.term = ins.args[0] ?? 3; gl.label.termMode = ins.args[1] ?? 1; break;
      case 'SD': this.#fontDefinition(gl.label.sd, a); break;
      case 'AD': this.#fontDefinition(gl.label.ad, a); break;
      case 'SS': gl.label.alt = false; break;
      case 'SA': gl.label.alt = true; break;
      case 'FI': gl.label.fi = a.length ? Math.trunc(a[0]) : null; gl.label.alt = false; break;
      case 'FN': gl.label.fn = a.length ? Math.trunc(a[0]) : null; break;
      case 'SI': gl.label.size = a.length >= 2 ? { rel: false, w: a[0], h: a[1] } : null; break;
      case 'SR': gl.label.size = { rel: true, w: a[0] ?? 0.75, h: a[1] ?? 1.5 }; break;
      case 'SL': gl.label.slant = a[0] ?? 0; break;
      case 'DI': gl.label.dir = a.length >= 2 && (a[0] || a[1]) ? { rel: false, run: a[0], rise: a[1] } : { rel: false, run: 1, rise: 0 }; break;
      case 'DR': gl.label.dir = a.length >= 2 && (a[0] || a[1]) ? { rel: true, run: a[0], rise: a[1] } : { rel: false, run: 1, rise: 0 }; break;
      case 'DV': this.#textPath(a); break;
      case 'LO': gl.label.lo = Math.trunc(a[0] ?? 1); break;
      case 'ES': gl.label.es = [a[0] ?? 0, a[1] ?? 0]; break;
      case 'CP': this.#characterPlot(a); break;
      case 'TD': gl.label.td = a[0] === 1 ? 1 : 0; break;
      case 'CF': gl.label.cf = Math.trunc(a[0] ?? 0); break;
      case 'SB': gl.label.sb = a[0] === 1 ? 1 : 0; break;
      default:
        if (!IGNORED.has(op)) this.#unsupported(op);
    }
  }

  /**
   * DV (TRM 23-46): text path (0 right, 1 down, 2 left, 3 up) and line feed direction (0 normal,
   * 1 reversed); values outside 0–3 and 0–1 leave the instruction ignored.
   * @param {number[]} a Path, line.
   * @returns {void}
   */
  #textPath(a) {
    const path = Math.trunc(a[0] ?? 0);
    const line = Math.trunc(a[1] ?? 0);
    if (path < 0 || path > 3 || line < 0 || line > 1) {
      this.#outOfRange('DV', a);
      return;
    }
    this.gl.label.dv = path;
    this.gl.label.dvLine = line;
  }

  /**
   * Reports an instruction left out because a parameter is outside its functional range (TRM
   * 17-10: such values "may produce unexpected results"; HP printers ignore the instruction).
   * @param {string} op Mnemonic.
   * @param {number[]} a Parameters.
   * @returns {void}
   */
  #outOfRange(op, a) {
    this.interp.report('hpglUnsupported', `HP-GL/2 ${op}${a.join(',')}: a parameter is outside its range; the instruction is ignored`, this.at, {
      key: `glrange${op}`, params: { command: op },
    });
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
   * the current palette (PCL 5 Color TRM, "HP-GL/2 Imaging Mode"); while the job still has the
   * black-and-white palette of a reset, it is kept (a monochrome PCL 5e printer has two pens).
   * @returns {void}
   */
  #initialize() {
    const s = this.s;
    const saved = s.gl.savedCursor;
    s.gl = createGlState(s.pf);
    s.gl.entered = true;
    s.gl.savedCursor = saved;
    this.parser.term = 3;
    this.parser.printTerminator = false;
    if (!s.palette.simple) this.#setPalette(hpglPalette(8));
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
    gl.iwUser = null;
    if (a.length < 4) {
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
    const ro = [0, 90, 180, 270].includes(angle) ? angle : 0;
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
    // SC binds a window given in user units to its plotter units of the scaling so far (TRM 19-29)
    if (gl.iwUser) {
      gl.iw = this.#windowPlu(gl.iwUser);
      gl.iwUser = null;
    }
    if (a.length < 4) {
      gl.sc = null;
      return;
    }
    const type = Math.trunc(a[4] ?? 0);
    gl.sc = {
      type: type === 1 || type === 2 ? type : 0, xmin: a[0], xmax: a[1], ymin: a[2], ymax: a[3],
      left: a[5] ?? 50, bottom: a[6] ?? 50,
    };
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
   * The effective window (TRM 17-19): picture frame, soft-clip window and logical page, as a
   * device rectangle.
   * @returns {number[]} x0, y0, x1, y1.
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
    const n = colors.length;
    let i = pen;
    if (i >= n) i = n <= 2 ? 1 : ((i - 1) % (n - 1)) + 1;
    return colors[Math.max(0, i)];
  }

  /**
   * Paint for HP-GL/2 marks: pen color, pattern density and the PCL print model (ROP from MC or
   * the PCL logical operation; HP-GL/2 transparency mode TR is pattern transparency).
   * @param {number[]} color RGB.
   * @param {number} dens Share of the area the pattern covers.
   * @returns {object} Paint.
   */
  #paint(color, dens) {
    const s = this.s;
    const gl = this.gl;
    return { color: color.slice(), density: dens, image: null, rop: gl.mc ?? s.rop, st: s.sourceTransparent, pt: gl.tr === 1 };
  }

  /**
   * Line width of the selected pen in device dots (TRM 22-29): metric in mm or relative to the
   * P1–P2 diagonal; at least one dot (PW 0 is the thinnest line the printer draws).
   * @returns {number} Width.
   */
  #lineWidth() {
    const gl = this.gl;
    const w = gl.pw.pens[gl.sp] ?? gl.pw.all;
    let dots;
    if (gl.wu === 1) {
      const diag = Math.hypot(gl.p2[0] - gl.p1[0], gl.p2[1] - gl.p1[1]);
      dots = (w / 100) * diag * this.#dotsPerPlu();
    } else dots = (w / 25.4) * U * this.interp.k;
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
        const spacing = ft.a > 0 ? ft.a : 0.01 * Math.hypot(this.gl.p2[0] - this.gl.p1[0], this.gl.p2[1] - this.gl.p1[1]);
        const d = Math.min(1, this.#lineWidth() / Math.max(1, spacing * this.#dotsPerPlu()));
        return ft.type === 4 ? 1 - (1 - d) * (1 - d) : d;
      }
      case 10: return Math.max(0, Math.min(100, ft.a)) / 100;
      case 11: return this.gl.rf[ft.a] ?? 1;
      case 21: {
        const img = crossHatch(Math.trunc(ft.a));
        return img ? density(img) : 1;
      }
      case 22: {
        const pat = this.interp.store.get('pattern', Math.trunc(ft.a), this.interp.depth > 0 ? this.interp.callOffset : this.at);
        return pat ? density(pat) : 1;
      }
      default: return 1;
    }
  }

  /**
   * Density of screened vectors (TRM 22-39, SV) for lines.
   * @returns {number} Density.
   */
  #lineDensity() {
    const sv = this.gl.sv;
    if (sv.type === 1) return Math.max(0, Math.min(100, sv.a)) / 100;
    if (sv.type === 21) {
      const img = crossHatch(Math.trunc(sv.a));
      return img ? density(img) : 1;
    }
    return 1;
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
    if (x1 < clip[0] || x0 > clip[2] || y1 < clip[1] || y0 > clip[3]) return;
    interp.marks.push({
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
    this.#emit(polys, 'nonzero', this.#paint(this.#penColor(gl.sp), this.#lineDensity()), w);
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
    if (lt.mode === 1) len = (lt.len / 25.4) * U * this.interp.k;
    else len = (lt.len / 100) * Math.hypot(gl.p2[0] - gl.p1[0], gl.p2[1] - gl.p1[1]) * this.#dotsPerPlu();
    const pattern = pct.map((p) => (p / 100) * len);
    if (lt.type < 0) {
      // adaptive: a whole number of patterns per line (TRM 22-24)
      let total = 0;
      for (let i = 2; i < dev.length; i += 2) total += Math.hypot(dev[i] - dev[i - 2], dev[i + 1] - dev[i - 1]);
      const n = Math.max(1, Math.round(total / len));
      const k = total / (n * len) || 1;
      return dashPolyline(dev, pattern.map((p) => p * k), { pos: 0 });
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
    // hatching (FT 3) and cross-hatching (FT 4) are lines (TRM 22-9)
    if (gl.ft.type === 3 || gl.ft.type === 4) {
      const lines = this.#hatchLines(polys, rule);
      if (lines) {
        this.#emit(lines.map((p) => this.#devicePoints(p)), 'nonzero', this.#paint(this.#penColor(gl.sp), 1), 1);
        return;
      }
    }
    const dev = polys.map((p) => this.#devicePoints(p));
    // a fill type of 2 (solid unidirectional) is drawn like 1
    this.#emit(dev, rule, this.#paint(this.#penColor(gl.sp), this.#fillDensity()), 2);
  }

  /**
   * The lines of a hatched fill (FT 3; FT 4 adds the lines at right angles, TRM 22-9): parallel
   * lines of the pen's width at the fill angle, `spacing` apart (current units; 0 means 1 % of
   * the P1-P2 diagonal), through the anchor corner (AC), cut to the inside of the polygons.
   * @param {number[][]} polys Polygons (plotter units).
   * @param {'nonzero'|'evenodd'} rule Fill rule.
   * @returns {number[][]|null} The lines as thin rectangles (plotter units), or null when there
   *   would be too many to draw them one by one.
   */
  #hatchLines(polys, rule) {
    const gl = this.gl;
    const ft = gl.ft;
    let spacing = ft.a > 0 ? Math.hypot(...this.#deltaToPlu(ft.a, 0)) : 0;
    if (!(spacing > 0)) spacing = 0.01 * Math.hypot(gl.p2[0] - gl.p1[0], gl.p2[1] - gl.p1[1]);
    if (!(spacing > 0)) return null;
    const half = this.#lineWidth() / this.#dotsPerPlu() / 2;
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
          if (ub > ua) out.push([...back(ua, v - half), ...back(ub, v - half), ...back(ub, v + half), ...back(ua, v + half)]);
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
   * Adds a point to the pending polyline (pen down) or to the polygon buffer.
   * @param {number} x X (plotter units).
   * @param {number} y Y.
   * @param {boolean} down Pen down for this move.
   * @returns {void}
   */
  #moveTo(x, y, down) {
    const gl = this.gl;
    if (gl.pm) {
      const pm = gl.pm;
      if (down) {
        if (!pm.cur) pm.cur = [gl.pen[0], gl.pen[1]];
        pm.cur.push(x, y);
      } else {
        if (pm.cur && pm.cur.length >= 4) pm.polys.push(pm.cur);
        pm.cur = null;
      }
    } else if (down) {
      if (!this.line) this.line = [gl.pen[0], gl.pen[1]];
      this.line.push(x, y);
    } else this.#flushLine();
    gl.pen = [x, y];
  }

  /**
   * Draws the pending polyline.
   * @returns {void}
   */
  #flushLine() {
    const line = this.line;
    this.line = null;
    if (line && line.length >= 4) this.#stroke(line, false);
    this.phase = { pos: 0 };
  }

  /**
   * PU, PD, PA, PR (TRM 20-30 … 20-46): moves through coordinate pairs.
   * @param {number[]} a Coordinates.
   * @param {boolean} abs Absolute coordinates.
   * @returns {void}
   */
  #plot(a, abs) {
    const gl = this.gl;
    if (gl.sm !== null && a.length >= 2) this.#symbolsAt(a, abs);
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
        this.#flushLine();
        // symbols so far are drawn with the pen of their points
        if (marks.length) this.#symbolsAtPlu(marks.splice(0));
        gl.sp = Math.max(0, Math.trunc(st.pen));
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
      if (gl.sm !== null) marks.push(x, y);
    }
    // SM marks every coordinate of PE too (TRM 22-35)
    if (marks.length) this.#symbolsAtPlu(marks);
  }

  /**
   * AA / AR (TRM 20-9, 20-13): arc around a centre from the pen position.
   * @param {number[]} a Centre x, y, sweep angle, chord angle.
   * @param {boolean} abs Absolute centre.
   * @returns {void}
   */
  #arc(a, abs) {
    if (a.length < 3) return;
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
    const r = Math.hypot(px - cx, py - cy);
    const start = (Math.atan2(py - cy, px - cx) * 180) / Math.PI;
    // a negative user-unit axis turns the sweep around
    const t = scaling(gl);
    const sweep = a[2] * (Math.sign(t.ax * t.ay) || 1);
    const pts = arcPoints(cx, cy, r, start, sweep, a[3] ?? 5);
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
    const gl = this.gl;
    const [px, py] = gl.pen;
    const pt = (x, y) => {
      if (abs) return this.#toPlu(x, y);
      const [dx, dy] = this.#deltaToPlu(x, y);
      return [px + dx, py + dy];
    };
    const [ix, iy] = pt(a[0], a[1]);
    const [ex, ey] = pt(a[2], a[3]);
    // circle through three points
    const d = 2 * (px * (iy - ey) + ix * (ey - py) + ex * (py - iy));
    if (Math.abs(d) < 1e-9) {
      // collinear: a straight line to the end point
      this.#moveTo(ex, ey, gl.down);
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
    for (let i = 2; i < pts.length - 2; i += 2) this.#moveTo(pts[i], pts[i + 1], gl.down);
    this.#moveTo(ex, ey, gl.down);
  }

  /**
   * BZ / BR (TRM 20-19, 20-22): cubic Bézier curves, three points each.
   * @param {number[]} a Control points.
   * @param {boolean} abs Absolute points.
   * @returns {void}
   */
  #bezier(a, abs) {
    const gl = this.gl;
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
    const [cx, cy] = gl.pen;
    const t = scaling(gl);
    const r = Math.abs(a[0] * t.ax);
    const pts = arcPoints(cx, cy, r, 0, 360, a[1] ?? 5);
    pts.length -= 2;
    if (gl.pm) {
      if (gl.pm.cur && gl.pm.cur.length >= 4) gl.pm.polys.push(gl.pm.cur);
      gl.pm.cur = null;
      gl.pm.polys.push(pts);
      return;
    }
    this.#stroke(pts, true);
  }

  // ---------------------------------------------------------------- polygons

  /**
   * PM (TRM 21-34): 0 starts the polygon buffer, 1 closes a subpolygon, 2 closes the buffer.
   * @param {number} v Mode.
   * @returns {void}
   */
  #polygonMode(v) {
    const gl = this.gl;
    if (v === 0) {
      gl.pm = { polys: [], cur: null };
      gl.savedPm = null;
    } else if (gl.pm) {
      if (gl.pm.cur && gl.pm.cur.length >= 4) gl.pm.polys.push(gl.pm.cur);
      gl.pm.cur = null;
      if (v === 2) {
        gl.savedPm = gl.pm.polys;
        gl.pm = null;
      }
    }
  }

  /**
   * FP (TRM 21-31): fills the polygon buffer.
   * @param {'nonzero'|'evenodd'} rule Fill rule (FP 0 even-odd, FP 1 non-zero).
   * @returns {void}
   */
  #fillBuffer(rule) {
    const polys = this.gl.savedPm;
    if (polys?.length) this.#fill(polys, rule);
  }

  /**
   * EP (TRM 21-21): draws the outline of the polygon buffer.
   * @returns {void}
   */
  #edgeBuffer() {
    for (const p of this.gl.savedPm ?? []) this.#stroke(p, true);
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
    const pts = [px, py, x, py, x, y, px, y];
    if (filled) this.#fill([pts], 'nonzero');
    else this.#stroke(pts, true);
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
    const t = scaling(gl);
    const r = a[0] * Math.abs(t.ax);
    const pts = [cx, cy, ...arcPoints(cx, cy, Math.abs(r), a[1] + (r < 0 ? 180 : 0), a[2], a[3] ?? 5)];
    if (Math.abs(a[2]) >= 360) pts.splice(0, 2);
    if (filled) this.#fill([pts], 'nonzero');
    else this.#stroke(pts, true);
  }

  // ---------------------------------------------------------------- attributes

  /**
   * FT (TRM 22-9): fill type and its parameters.
   * @param {number[]} a Type, option 1, option 2.
   * @returns {void}
   */
  #fillType(a) {
    const type = Math.trunc(a[0] ?? 1);
    if (![1, 2, 3, 4, 10, 11, 21, 22].includes(type)) {
      this.#outOfRange('FT', a);
      return;
    }
    if (type === 10 && a.length < 2) return; // FT10 without a level keeps the last one
    this.gl.ft = { type, a: a[1] ?? 0, b: a[2] ?? 0 };
  }

  /**
   * LA (TRM 22-15): pairs of kind and value (1 line ends, 2 joins, 3 miter limit).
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
      if (a[i] === 1) la.cap = Math.trunc(a[i + 1]) || 1;
      else if (a[i] === 2) la.join = Math.trunc(a[i + 1]) || 1;
      else if (a[i] === 3) la.miter = Math.max(1, a[i + 1]);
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
    const type = Math.trunc(a[0]);
    if (Math.abs(type) > 8) {
      this.#outOfRange('LT', a);
      return;
    }
    gl.lt = { type, len: a[1] > 0 ? a[1] : gl.lt.len, mode: a[2] === 1 ? 1 : (a.length >= 3 ? 0 : gl.lt.mode) };
  }

  /**
   * UL (TRM 22-44): user-defined line type (gaps and dashes in percent of the pattern).
   * @param {number[]} a Index and lengths.
   * @returns {void}
   */
  #userLineType(a) {
    const gl = this.gl;
    if (!a.length) {
      gl.ul = {};
      return;
    }
    const idx = Math.abs(Math.trunc(a[0]));
    if (a.length === 1) {
      delete gl.ul[idx];
      return;
    }
    const parts = a.slice(1).map((v) => Math.max(0, v));
    const total = parts.reduce((x, y) => x + y, 0) || 1;
    gl.ul[idx] = parts.map((v) => (v * 100) / total);
  }

  /**
   * PW (TRM 22-29): width for one pen or all pens.
   * @param {number[]} a Width, pen.
   * @returns {void}
   */
  #penWidth(a) {
    const gl = this.gl;
    const w = a.length ? Math.max(0, a[0]) : (gl.wu ? DEFAULT_WIDTH_REL : DEFAULT_WIDTH_MM);
    if (a.length >= 2) gl.pw.pens[Math.trunc(a[1])] = w;
    else gl.pw = { all: w, pens: {} };
  }

  /**
   * RF (TRM 22-32): raster fill pattern; only its density is kept.
   * @param {number[]} a Index, width, height, pen numbers.
   * @returns {void}
   */
  #rasterFill(a) {
    if (a.length < 3) return;
    const n = Math.trunc(a[1]) * Math.trunc(a[2]);
    const pens = a.slice(3, 3 + n);
    const on = pens.filter((p) => p !== 0).length;
    this.gl.rf[Math.trunc(a[0])] = n > 0 ? on / n : 1;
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
   * A palette HP-GL/2 can program: a simple (fixed) palette is replaced by the default HP-GL/2
   * palette first, since a job that programs pens draws in color (PCL 5 Color TRM: IN/BP create
   * the programmable palette).
   * @returns {object} Palette.
   */
  #programmable() {
    if (this.s.palette.simple) this.#setPalette(hpglPalette(8));
    return this.s.palette;
  }

  /**
   * NP: number of pens (power of two, at least 2).
   * @param {number} n Pens.
   * @returns {void}
   */
  #numberOfPens(n) {
    const p = this.#programmable();
    let size = 2;
    while (size < n && size < 256) size *= 2;
    const old = p.colors;
    const next = hpglPalette(size);
    for (let i = 0; i < Math.min(old.length, size); i++) next.colors[i] = old[i].slice();
    this.#setPalette(next);
  }

  /**
   * PC: color of a pen (in the color range CR); PC without color restores the default.
   * @param {number[]} a Pen, red, green, blue.
   * @returns {void}
   */
  #programPen(a) {
    if (!a.length) {
      const n = this.#programmable().colors.length;
      this.#setPalette(hpglPalette(n));
      return;
    }
    const p = this.#programmable();
    const pen = Math.trunc(a[0]);
    if (pen < 0 || pen >= p.colors.length) return;
    if (a.length < 4) {
      p.colors[pen] = hpglPalette(Math.max(8, pen + 1)).colors[pen].slice();
      return;
    }
    const cr = this.gl.cr;
    const comp = (v, lo, hi) => Math.max(0, Math.min(255, Math.round(((v - lo) / ((hi - lo) || 1)) * 255)));
    p.colors[pen] = [comp(a[1], cr[0], cr[1]), comp(a[2], cr[2], cr[3]), comp(a[3], cr[4], cr[5])];
  }

  // ---------------------------------------------------------------- labels

  /**
   * SD / AD (TRM 23-68, 23-18): pairs of kind and value.
   * @param {object} def Font definition to change.
   * @param {number[]} a Parameters.
   * @returns {void}
   */
  #fontDefinition(def, a) {
    const fields = { 1: 'symbolSet', 2: 'spacing', 3: 'pitch', 4: 'height', 5: 'style', 6: 'weight', 7: 'typeface' };
    if (!a.length) {
      Object.assign(def, { symbolSet: 277, spacing: 0, pitch: 9, height: 11.5, style: 0, weight: 0, typeface: 48 });
      return;
    }
    for (let i = 0; i + 1 < a.length; i += 2) {
      const f = fields[Math.trunc(a[i])];
      if (f) def[f] = a[i + 1];
    }
    this.gl.label.size = null; // a font definition sets the size again (TRM 23-8)
  }

  /**
   * The font and size of label characters now.
   * @returns {{font: object|null, emDots: number, xScale: number, advance: number|null,
   *   lineDots: number, capDots: number}} Font (outline source), em size and horizontal scale in
   *   device dots, fixed advance (or null for proportional fonts), line spacing and cap height.
   */
  #labelFont() {
    const gl = this.gl;
    const L = gl.label;
    const def = L.alt ? L.ad : L.sd;
    const dpi = this.interp.dpi;
    const font = this.interp.hpglFont(L.alt ? L.fn : L.fi, def, this.at);
    const fixed = font ? font.fixed : def.spacing === 0;
    let emDots = (Math.max(0.25, def.height) / 72) * dpi;
    let advance = fixed ? dpi / Math.max(0.1, def.pitch) : null;
    let xScale = 1;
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
      xScale = advance / (0.6 * emDots);
      lineDots = Math.abs(h) * 2;
      if (!fixed) advance = null;
    } else if (fixed && font?.ttf) {
      const ttf = font.ttf;
      const upem = ttf.unitsPerEm || 2048;
      const g = ttf.glyphIndex(0x20) || ttf.glyphIndex(0x4d);
      const natural = ((ttf.advance(g) || upem * 0.6) / upem) * emDots;
      xScale = advance / natural;
    }
    return { font, emDots, xScale, advance, lineDots, capDots: emDots * 0.7 };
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
   * to the end of the label.
   * @param {number[]} text Byte codes.
   * @returns {void}
   */
  #label(text) {
    const gl = this.gl;
    const L = gl.label;
    if (!L.crPoint) L.crPoint = gl.pen.slice();
    // split into lines (CR/LF), keeping the codes that print
    const f = this.#labelFont();
    const ax = this.#labelAxes();
    const es = L.es;
    const draw = !this.interp.indexing && !this.interp.textOnly && gl.sp !== null;
    const polys = [];
    // label origin (TRM 23-62): offsets of the whole label from the pen
    const lines = [[]];
    for (const c of text) {
      if (L.td === 0 && c === 0x0a) lines.push([]);
      else lines[lines.length - 1].push(c); // CR stays in its line: it returns there at once (TRM 23-5)
    }
    const advanceOf = (c) => {
      if (f.advance !== null) return f.advance;
      const ttf = f.font?.ttf;
      if (!ttf) return f.emDots * 0.5 * f.xScale;
      const g = this.#glyphIndex(f.font, c);
      return ((ttf.advance(g) || 0) / (ttf.unitsPerEm || 2048)) * f.emDots * f.xScale;
    };
    const extraX = (es[0] || 0) * (f.advance ?? f.emDots * 0.6);
    const { T, N, vertical, lineStep, step: pathStep } = this.#textPathSteps(f);
    const stepOf = (c) => pathStep(advanceOf(c) + extraX);
    const path = L.dv & 3;
    const lo = L.lo;
    const base = lo > 10 ? lo - 10 : lo;
    const col = Math.floor((Math.max(1, Math.min(9, base)) - 1) / 3); // 0 left, 1 centre, 2 right
    const row = (Math.max(1, Math.min(9, base)) - 1) % 3; // 0 bottom, 1 middle, 2 top
    const [px, py] = this.#device(gl.pen[0], gl.pen[1]);
    let penX = px;
    let penY = py;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      // places of the characters in label coordinates from the start of the line; on the
      // leftward path each character begins left of the one before
      const placed = [];
      let su = 0;
      let sv = 0;
      let len = 0;
      let crLast = false;
      let alt = L.alt;
      for (const c of line) {
        if (L.td === 0 && c < 0x20) {
          if (c === 0x0d) {
            su = 0;
            sv = 0;
            crLast = true;
            continue;
          }
          if (c === 0x08) {
            const back = vertical ? stepOf(0x20) : advanceOf(0x20);
            su -= T[0] * back;
            sv -= T[1] * back;
          } else if (c === 0x0e) alt = true;
          else if (c === 0x0f) alt = false;
          continue;
        }
        crLast = false;
        const step = stepOf(c);
        if (path === 2) su -= step;
        placed.push({ c, u: su, v: sv, adv: advanceOf(c) + extraX });
        if (path !== 2) {
          su += T[0] * step;
          sv += T[1] * step;
        }
        len = Math.max(len, Math.abs(su * T[0] + sv * T[1]));
      }
      // label origin (TRM 23-62): left, centre and right are the start, middle and end of the
      // line along its text path; bottom, middle and top move by the cap height on horizontal
      // paths (a vertical column starts with its first character at the pen)
      const along = col === 0 ? 0 : col === 1 ? -len / 2 : -len;
      let du = T[0] * along;
      let dv = T[1] * along;
      if (!vertical) dv += row === 0 ? 0 : row === 1 ? -f.capDots / 2 : -f.capDots;
      if (lo > 10) {
        // offset origins: half a character cell away from the pen
        const half = (f.advance ?? f.emDots * 0.6) / 2;
        if (col === 0) du += half;
        if (col === 2) du -= half;
        if (row === 0) dv += f.capDots / 2;
        if (row === 2) dv -= f.capDots / 2;
      }
      const fu = N[0] * lineStep * li;
      const fv = N[1] * lineStep * li;
      const ox = px + ax.ux * (du + fu) + ax.vx * (dv + fv);
      const oy = py + ax.uy * (du + fu) + ax.vy * (dv + fv);
      // page text runs along the label's baseline: positions in its own frame, so a rotated
      // label stays one line, and characters outside the window are not text of the page
      const ulen = Math.hypot(ax.ux, ax.uy) || 1;
      const bx = ax.ux / ulen;
      const by = ax.uy / ulen;
      const win = this.interp.textOnly ? this.#clip() : null;
      for (const q of placed) {
        const x = ox + ax.ux * q.u + ax.vx * q.v;
        const y = oy + ax.uy * q.u + ax.vy * q.v;
        if (draw && q.c !== 0x20) this.#glyphPolys(f, q.c, x, y, ax, polys);
        // the label is text of the page (search, FR-070)
        if (this.interp.textOnly && gl.sp !== null) {
          const ex = x + ax.ux * q.adv;
          const ey = y + ax.uy * q.adv;
          const xs = [x, ex, x - ax.vx * f.capDots, ex - ax.vx * f.capDots];
          const ys = [y, ey, y - ax.vy * f.capDots, ey - ax.vy * f.capDots];
          const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
          if (box[2] <= win[0] || box[0] >= win[2] || box[3] <= win[1] || box[1] >= win[3]) continue;
          this.interp.noteLabelChar(f.font, q.c, box, x * bx + y * by, y * bx - x * by, q.adv * ulen, f.capDots);
        }
      }
      L.alt = alt;
      penX = ox + ax.ux * su + ax.vx * sv;
      penY = oy + ax.uy * su + ax.vy * sv;
      if (crLast && li === lines.length - 1) {
        penX = px + ax.ux * fu + ax.vx * fv;
        penY = py + ax.uy * fu + ax.vy * fv;
      }
    }
    this.interp.marked = this.interp.marked || text.some((c) => c > 0x20);
    if (draw && polys.length) {
      // CF (TRM 23-20) edge modes are drawn filled
      this.#emit(polys, 'nonzero', this.#paint(this.#penColor(gl.sp), 1), Math.max(1, f.emDots / 20));
    }
    // the pen moves to the end of the label (next character position)
    const [dx, dy] = this.#deviceDeltaToPlu(penX - px, penY - py);
    gl.pen = [gl.pen[0] + dx, gl.pen[1] + dy];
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
    if (font.gid) return font.gid(c, this.at) || 0;
    const cp = font.unicode ? font.unicode[c] : c;
    if (cp === undefined || cp === 0xffff) return 0;
    return font.ttf.glyphIndex(cp);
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
    const ttf = f.font?.ttf;
    if (!ttf) return;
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
    if (a.length < 2) {
      // carriage return and line feed
      if (!gl.label.crPoint) gl.label.crPoint = gl.pen.slice();
      gl.pen = gl.label.crPoint.slice();
      const fu = N[0] * lineStep;
      const fv = N[1] * lineStep;
      const [dx, dy] = this.#deviceDeltaToPlu(ax.ux * fu + ax.vx * fv, ax.uy * fu + ax.vy * fv);
      gl.pen = [gl.pen[0] + dx, gl.pen[1] + dy];
      gl.label.crPoint = gl.pen.slice();
      return;
    }
    const sp = a[0] * step(f.advance ?? f.emDots * 0.6);
    const du = T[0] * sp - N[0] * a[1] * lineStep;
    const dv = T[1] * sp - N[1] * a[1] * lineStep;
    const [dx, dy] = this.#deviceDeltaToPlu(ax.ux * du + ax.vx * dv, ax.uy * du + ax.vy * dv);
    gl.pen = [gl.pen[0] + dx, gl.pen[1] + dy];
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
    const saved = [gl.pen.slice(), L.lo];
    L.lo = 5;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      gl.pen = [pts[i], pts[i + 1]];
      this.#label([gl.sm]);
    }
    [gl.pen, L.lo] = saved;
  }
}
