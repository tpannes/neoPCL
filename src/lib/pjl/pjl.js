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
 * General environment variables (PJL TRM ch. 6, "Environment Variables"): valid in SET and
 * DEFAULT without a modifier. `LPARM:<language>` qualifies only variables of that printer
 * language (PJL TRM pp. 6-14, 6-47), so a general variable with it is not valid.
 */
const GENERAL = new Set(['COPIES', 'QTY', 'RESOLUTION', 'PAPER', 'MEDIASOURCE', 'ORIENTATION', 'DUPLEX', 'BINDING']);

/**
 * Variables of a SET or DEFAULT line that change the general environment: all of them without
 * a modifier, none with `LPARM:` or `IPARM:` (these never change a general variable).
 * @param {PjlCommand} c Parsed line.
 * @returns {Record<string,string>} Variables to apply.
 */
export function environmentVariables(c) {
  return c.modifier ? {} : c.variables;
}

/**
 * General variables a SET or DEFAULT line qualifies with a modifier (not valid, see GENERAL).
 * @param {PjlCommand} c Parsed line.
 * @returns {string[]} Variable names.
 */
export function misqualifiedVariables(c) {
  if (!c.modifier || (c.command !== 'SET' && c.command !== 'DEFAULT')) return [];
  return Object.keys(c.variables).filter((k) => GENERAL.has(k));
}

/**
 * @typedef {object} PjlCommand
 * @property {number} offset Byte offset of the line.
 * @property {string} text The line as written (without line end).
 * @property {string} command Command name in upper case ("" for a bare `@PJL`).
 * @property {string|null} modifier Modifier such as `LPARM:PCL`, or null.
 * @property {Record<string,string>} variables Variables in upper case → value (quotes removed).
 * @property {string|null} name Name of a JOB/EOJ (NAME="…"), or the variable a SET sets.
 * @property {boolean} known True if the command is a documented PJL command.
 * @property {number} [length] Length of the line in bytes, with its line end.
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

/** PJL reset conditions in a job (PJL TRM p. 6-9): they load the user defaults into the current environment. */
const RESETS = new Set(['RESET', 'JOB', 'EOJ', 'INITIALIZE']);

/**
 * Empty job settings.
 * @returns {PjlSettings & {duplexOn: boolean|null, binding: string|null}} Settings.
 */
function emptySettings() {
  return {
    copies: null, duplex: null, resolution: null, paper: null, mediaSource: null,
    orientation: null, duplexOn: null, binding: null,
  };
}

/**
 * Number of copies a SET or DEFAULT line sets (COPIES or QTY). Values below 1 are out of range
 * and ignored (PJL TRM p. 2-9, appendix A).
 * @param {Record<string,string>} v Variables.
 * @returns {number|null} Copies, or null if the line sets none.
 */
export function copiesValue(v) {
  const n = toInt(v.QTY ?? v.COPIES ?? '');
  return n !== null && n >= 1 ? n : null;
}

/**
 * Applies the variables of a SET or DEFAULT line to an environment.
 * @param {ReturnType<typeof emptySettings>} e Environment.
 * @param {Record<string,string>} v Variables.
 * @returns {void}
 */
function applyVariables(e, v) {
  e.copies = copiesValue(v) ?? e.copies;
  if (v.RESOLUTION !== undefined) e.resolution = toInt(v.RESOLUTION) ?? e.resolution;
  if (v.PAPER !== undefined) e.paper = v.PAPER.toUpperCase();
  if (v.MEDIASOURCE !== undefined) e.mediaSource = v.MEDIASOURCE.toUpperCase();
  if (v.ORIENTATION !== undefined) e.orientation = v.ORIENTATION.toUpperCase();
  if (v.DUPLEX !== undefined) e.duplexOn = v.DUPLEX.toUpperCase() === 'ON';
  if (v.BINDING !== undefined) e.binding = v.BINDING.toUpperCase();
  if (e.duplexOn !== null) e.duplex = !e.duplexOn ? 'off' : e.binding === 'SHORTEDGE' ? 'short' : 'long';
}

/**
 * Collects PJL lines and the job settings they make. PJL keeps two environments (PJL TRM
 * pp. 6-9 to 6-11): SET changes the PJL current environment, DEFAULT the user default
 * environment, and a PJL reset condition (RESET, JOB, EOJ, INITIALIZE, and a UEL outside of a JOB
 * and EOJ pair) loads the user defaults into the current environment. `settings` are the current environment's values when the last
 * printer language was entered (before any ENTER: its values so far).
 */
export class PjlState {
  constructor() {
    /** @type {PjlCommand[]} */
    this.commands = [];
    /** User default environment (DEFAULT). */
    this.user = emptySettings();
    /** PJL current environment (SET). */
    this.current = emptySettings();
    /** Open JOB commands without their EOJ; they can be nested (PJL TRM p. 5-5). */
    this.jobs = 0;
    /** True once a language was entered. */
    this.entered = false;
    /** True after PJL lines that entered no language, or a UEL: the next print data uses the environment they leave. */
    this.pending = false;
    /** True once SET gave values since the last language was entered or the last reset condition. */
    this.changed = false;
    /** True once DEFAULT gave values since the last language was entered. */
    this.changedUser = false;
    /** @type {{offset: number, settings: object}[]} The environment at every ENTER LANGUAGE. */
    this.entries = [];
    /** @type {PjlSettings} */
    this.settings = { ...this.#public(), jobName: null, language: null };
  }

  /**
   * The current environment's values as job settings.
   * @returns {object} Settings without job name and language.
   */
  #public() {
    const { duplexOn, binding, ...rest } = this.current;
    return rest;
  }

  /**
   * Adds a PJL line.
   * @param {string} text Line text.
   * @param {number} offset Byte offset.
   * @param {number} [length] Length of the line in bytes (with its line end).
   * @returns {PjlCommand} The parsed command.
   */
  add(text, offset, length) {
    const c = parsePjlLine(text, offset);
    if (length !== undefined) c.length = length;
    this.commands.push(c);
    this.pending = c.command !== 'ENTER';
    if (c.command === 'ENTER') this.changed = this.changedUser = false;
    else if (c.command === 'SET') this.changed = true;
    else if (c.command === 'DEFAULT') this.changedUser = true;
    const s = this.settings;
    if (c.command === 'JOB' && s.jobName === null && c.name) s.jobName = c.name;
    if (c.command === 'ENTER' && c.variables.LANGUAGE) s.language = c.variables.LANGUAGE.toUpperCase();
    if (c.command === 'INITIALIZE') this.user = emptySettings();
    if (c.command === 'DEFAULT') applyVariables(this.user, environmentVariables(c));
    if (c.command === 'JOB') this.jobs++;
    if (c.command === 'EOJ') this.jobs = Math.max(0, this.jobs - 1);
    if (RESETS.has(c.command)) this.#reset();
    if (c.command === 'SET') applyVariables(this.current, environmentVariables(c));
    // the settings a language part prints with: the current environment at ENTER LANGUAGE (a
    // reset condition after the job, such as EOJ, does not change them)
    if (c.command === 'ENTER') {
      this.entered = true;
      this.entries.push({ offset: c.offset, settings: this.#public() });
    }
    if (c.command === 'ENTER' || !this.entered) Object.assign(s, this.#public());
    return c;
  }

  /**
   * A UEL: outside of a JOB and EOJ pair it is a PJL reset condition, inside it only resets the
   * printer language (PJL TRM pp. 5-4, 6-9). Data that follows without an ENTER LANGUAGE uses the
   * environment it leaves (see begin()).
   * @returns {void}
   */
  uel() {
    if (this.jobs > 0) return;
    this.#reset();
    this.pending = true;
    if (!this.entered) Object.assign(this.settings, this.#public());
  }

  /**
   * PJL reset condition: the user defaults replace the current environment, and the values of SET
   * are gone.
   * @returns {void}
   */
  #reset() {
    this.current = { ...this.user };
    this.changed = false;
  }

  /**
   * Print data starts. Without an ENTER LANGUAGE the printer enters its default language here:
   * the data prints with the current environment (PJL TRM pp. 6-2, 6-3), which a reset condition
   * after the job (EOJ, RESET) does not change any more.
   * @param {number} offset Byte offset of the data.
   * @returns {void}
   */
  begin(offset) {
    if (!this.pending) return;
    this.pending = false;
    this.entries.push({ offset, settings: this.#public() });
    this.entered = true;
    // data after the job (a reset after EOJ) sets nothing: the settings stay those of the job
    if (this.changed || this.changedUser) Object.assign(this.settings, this.#public());
    this.changed = this.changedUser = false;
  }
}

/**
 * The PJL environment a language part at an offset prints with: the one at its ENTER LANGUAGE
 * (the job's settings if no ENTER comes before it).
 * @param {{settings: object, entries?: {offset: number, settings: object}[]}} pjl PJL state.
 * @param {number} offset Byte offset in the part.
 * @returns {object} Settings.
 */
export function pjlSettingsAt(pjl, offset) {
  let at = null;
  for (const e of pjl.entries ?? []) {
    if (e.offset > offset) break;
    at = e;
  }
  return at ? { ...pjl.settings, ...at.settings } : pjl.settings;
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
