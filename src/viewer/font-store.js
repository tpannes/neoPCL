/**
 * User fonts kept on the device (FR-042): font files the user assigned to printer fonts, stored
 * in IndexedDB and reused in later sessions. Nothing leaves the browser.
 *
 * A record: `key` (typeface number, or "xl:" and a PCL XL font name, + bold/italic, e.g. "4101:b" or
 * "xl:Courier:"), `typeface`, `bold`, `italic`,
 * `fileName`, `bytes` (ArrayBuffer), `source` ('file' or 'localFont'), `addedAt` (ms).
 * Without IndexedDB (private windows, blocked storage) the store is empty and changes last only
 * for the session.
 */

const DB = 'neopcl';
const STORE = 'userFonts';
/**
 * What this session changed and IndexedDB could not keep: records, or null for a removed one.
 * @type {Map<string, object|null>}
 */
const memory = new Map();

/**
 * Opens the database.
 * @returns {Promise<IDBDatabase|null>} Database, or null without IndexedDB.
 */
function openDb() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Runs one request in a transaction.
 * @param {'readonly'|'readwrite'} mode Mode.
 * @param {(store: IDBObjectStore) => IDBRequest} fn Request.
 * @returns {Promise<any>} Result, or undefined without IndexedDB.
 */
async function run(mode, fn) {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
    // e.g. the storage quota is used up: no error event, only abort
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error('transaction aborted'));
    };
  });
}

/**
 * Key of a user font. A PCL XL font name gets its own prefix, so that a name made of digits does
 * not share the key of the PCL 5 typeface number.
 * @param {number|string} typeface Typeface number (PCL 5) or font name (PCL XL).
 * @param {boolean} bold Bold.
 * @param {boolean} italic Italic.
 * @returns {string} Key.
 */
export const fontKey = (typeface, bold, italic) => `${typeof typeface === 'string' ? 'xl:' : ''}${typeface}:${bold ? 'b' : ''}${italic ? 'i' : ''}`;

/**
 * The stored user font of a printer font, if any.
 * @param {number|string} typeface Typeface number (PCL 5) or font name (PCL XL).
 * @param {boolean} bold Bold.
 * @param {boolean} italic Italic.
 * @returns {Promise<object|undefined>} Record.
 */
export async function findUserFont(typeface, bold, italic) {
  return (await listUserFonts()).find((r) => r.typeface === typeface && !!r.bold === !!bold && !!r.italic === !!italic);
}

/**
 * Removes the user font of a printer font, also one stored under the key of earlier versions
 * (a PCL XL name without its prefix).
 * @param {number|string} typeface Typeface number (PCL 5) or font name (PCL XL).
 * @param {boolean} bold Bold.
 * @param {boolean} italic Italic.
 * @returns {Promise<void>} Done.
 */
export async function removeUserFontOf(typeface, bold, italic) {
  const found = await findUserFont(typeface, bold, italic);
  if (found && found.key !== fontKey(typeface, bold, italic)) await removeUserFont(found.key);
  await removeUserFont(fontKey(typeface, bold, italic));
}

/**
 * All user fonts: the stored ones with this session's changes that could not be stored.
 * @returns {Promise<object[]>} Records.
 */
export async function listUserFonts() {
  let stored = [];
  try {
    stored = (await run('readonly', (st) => st.getAll())) ?? [];
  } catch {
    // only this session's fonts
  }
  const all = new Map(stored.map((r) => [r.key, r]));
  for (const [key, rec] of memory) {
    if (rec) all.set(key, rec);
    else all.delete(key);
  }
  return [...all.values()];
}

/**
 * Stores a user font (replacing one with the same key).
 * @param {{typeface: number|string, bold: boolean, italic: boolean, fileName: string, bytes: ArrayBuffer,
 *   source: 'file'|'localFont'}} f Font.
 * @returns {Promise<object>} The stored record.
 */
export async function putUserFont(f) {
  const rec = { ...f, key: fontKey(f.typeface, f.bold, f.italic), addedAt: f.addedAt ?? Date.now() };
  // a record of the same printer font under an earlier key goes
  const old = await findUserFont(f.typeface, f.bold, f.italic);
  if (old && old.key !== rec.key) await removeUserFont(old.key);
  memory.set(rec.key, rec);
  try {
    // without IndexedDB the result is undefined: the record stays in memory
    if (await run('readwrite', (st) => st.put(rec)) !== undefined && memory.get(rec.key) === rec) memory.delete(rec.key);
  } catch {
    // kept in memory for this session
  }
  return rec;
}

/**
 * Removes a user font.
 * @param {string} key Key.
 * @returns {Promise<void>} Done.
 */
export async function removeUserFont(key) {
  memory.set(key, null);
  try {
    await run('readwrite', (st) => st.delete(key));
    if (memory.get(key) === null) memory.delete(key);
  } catch {
    // removed for this session
  }
}

/**
 * User fonts in the form the library expects.
 * @param {object[]} records Records.
 * @returns {{typeface: number|string, bold: boolean, italic: boolean, bytes: Uint8Array, fileName: string, source: string}[]}
 *   Fonts.
 */
export function toLibraryFonts(records) {
  return records.map((r) => ({
    typeface: r.typeface, bold: r.bold, italic: r.italic, bytes: new Uint8Array(r.bytes), fileName: r.fileName, source: r.source,
  }));
}
