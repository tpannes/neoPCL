/**
 * PJL (Printer Job Language) parsing: the `@PJL` lines that wrap a PCL job and set job-wide
 * options such as copies, duplex and resolution (HP PJL Technical Reference, chapters 4–6).
 *
 * neoPCL only reads PJL; it never sends it to a printer. Unknown commands are kept so the
 * inspector can show them, and reported with an `info` diagnostic.
 */

/** PJL commands this module understands (PJL TRM chapter 6, command reference). */
const KNOWN = new Set([
  'JOB', 'EOJ', 'SET', 'DEFAULT', 'ENTER', 'COMMENT', 'RESET', 'INITIALIZE', 'ECHO', 'INFO',
  'INQUIRE', 'DINQUIRE', 'USTATUS', 'USTATUSOFF', 'RDYMSG', 'OPMSG', 'STMSG', 'ENTERLANGUAGE',
  'DMINFO', 'DMCMD', 'FSINIT', 'FSDIRLIST', 'FSQUERY', 'FSUPLOAD', 'FSDOWNLOAD', 'FSAPPEND',
  'FSDELETE', 'FSMKDIR',
]);

/**
 * @typedef {object} PjlCommand
 * @property {number} offset Byte offset of the line.
 * @property {string} text The line as written (without line end).
 * @property {string} command Command name in upper case ("" for a bare `@PJL`).
 * @property {string|null} modifier Modifier such as `LPARM:PCL`, or null.
 * @property {Record<string,string>} variables Variables in upper case → value (quotes removed).
 * @property {string|null} name Name of a JOB/EOJ (NAME="…"), or the variable a SET sets.
 * @property {boolean} known True if the command is a documented PJL command.
 */

/**
 * Parses one PJL line.
 * @param {string} text Line text starting with `@PJL`.
 * @param {number} offset Byte offset of the line in the job.
 * @returns {PjlCommand} Parsed command.
 */
export function parsePjlLine(text, offset) {
  let rest = text.replace(/^@PJL\s*/i, '');
  const cmdMatch = /^([A-Za-z]+)/.exec(rest);
  const command = cmdMatch ? cmdMatch[1].toUpperCase() : '';
  rest = rest.slice(cmdMatch ? cmdMatch[0].length : 0);
  /** @type {Record<string,string>} */
  const variables = {};
  let modifier = null;
  if (command === 'COMMENT' || command === 'ECHO' || command === 'RDYMSG' || command === 'OPMSG' || command === 'STMSG') {
    const t = rest.trim();
    if (t) variables.TEXT = t.replace(/^DISPLAY\s*=\s*/i, '').replace(/^"(.*)"$/, '$1');
  } else {
    const mod = /^\s*([A-Za-z]+\s*:\s*[A-Za-z0-9]+)/.exec(rest);
    if (mod && command !== 'JOB' && command !== 'EOJ') {
      modifier = mod[1].replace(/\s+/g, '').toUpperCase();
      rest = rest.slice(mod[0].length);
    }
    const re = /([A-Za-z][A-Za-z0-9_]*)\s*(?:=\s*("[^"]*"?|[^\s]+))?/g;
    let m;
    while ((m = re.exec(rest))) {
      const key = m[1].toUpperCase();
      let val = m[2] ?? '';
      if (val.startsWith('"')) val = val.replace(/^"/, '').replace(/"$/, '');
      variables[key] = val;
    }
  }
  let name = null;
  if (command === 'JOB' || command === 'EOJ') name = variables.NAME ?? null;
  else if (command === 'SET' || command === 'DEFAULT') name = Object.keys(variables)[0] ?? null;
  return { offset, text, command, modifier, variables, name, known: command === '' || KNOWN.has(command) };
}

/**
 * Job-wide settings that PJL lines can set and that matter for viewing.
 * @typedef {object} PjlSettings
 * @property {number|null} copies COPIES or QTY.
 * @property {'off'|'long'|'short'|null} duplex DUPLEX=ON with BINDING.
 * @property {number|null} resolution RESOLUTION in dpi.
 * @property {string|null} paper PAPER name.
 * @property {string|null} mediaSource MEDIASOURCE name.
 * @property {string|null} orientation ORIENTATION.
 * @property {string|null} jobName Name of the first JOB.
 * @property {string|null} language Language of the last ENTER LANGUAGE.
 */

/**
 * Collects PJL lines and the job settings they make.
 */
export class PjlState {
  constructor() {
    /** @type {PjlCommand[]} */
    this.commands = [];
    /** @type {PjlSettings} */
    this.settings = {
      copies: null, duplex: null, resolution: null, paper: null, mediaSource: null,
      orientation: null, jobName: null, language: null,
    };
    this.duplexOn = null;
    this.binding = null;
  }

  /**
   * Adds a PJL line.
   * @param {string} text Line text.
   * @param {number} offset Byte offset.
   * @returns {PjlCommand} The parsed command.
   */
  add(text, offset) {
    const c = parsePjlLine(text, offset);
    this.commands.push(c);
    const s = this.settings;
    if (c.command === 'JOB' && s.jobName === null && c.name) s.jobName = c.name;
    if (c.command === 'ENTER' && c.variables.LANGUAGE) s.language = c.variables.LANGUAGE.toUpperCase();
    if (c.command === 'SET' || c.command === 'DEFAULT') {
      const v = c.variables;
      if (v.COPIES !== undefined) s.copies = toInt(v.COPIES) ?? s.copies;
      if (v.QTY !== undefined) s.copies = toInt(v.QTY) ?? s.copies;
      if (v.RESOLUTION !== undefined) s.resolution = toInt(v.RESOLUTION) ?? s.resolution;
      if (v.PAPER !== undefined) s.paper = v.PAPER.toUpperCase();
      if (v.MEDIASOURCE !== undefined) s.mediaSource = v.MEDIASOURCE.toUpperCase();
      if (v.ORIENTATION !== undefined) s.orientation = v.ORIENTATION.toUpperCase();
      if (v.DUPLEX !== undefined) this.duplexOn = v.DUPLEX.toUpperCase() === 'ON';
      if (v.BINDING !== undefined) this.binding = v.BINDING.toUpperCase();
      if (this.duplexOn !== null) {
        s.duplex = !this.duplexOn ? 'off' : this.binding === 'SHORTEDGE' ? 'short' : 'long';
      }
    }
    return c;
  }
}

/**
 * Parses an integer variable value.
 * @param {string} v Value text.
 * @returns {number|null} The number, or null if it is not one.
 */
function toInt(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}
