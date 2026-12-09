/**
 * User fonts kept on the device (FR-042): font files the user assigned to printer fonts, stored
 * in IndexedDB and reused in later sessions. Nothing leaves the browser.
 *
 * A record: `key` (typeface number or PCL XL font name + bold/italic, e.g. "4101:b"), `typeface`, `bold`, `italic`,
 * `fileName`, `bytes` (ArrayBuffer), `source` ('file' or 'localFont'), `addedAt` (ms).
 * Without IndexedDB (private windows, blocked storage) the store is empty and changes last only
 * for the session.
 */

const DB = 'neopcl';
const STORE = 'userFonts';
/** Fallback when IndexedDB is not available. @type {Map<string, object>} */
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
  });
}

/**
 * Key of a user font.
 * @param {number|string} typeface Typeface number (PCL 5) or font name (PCL XL).
 * @param {boolean} bold Bold.
 * @param {boolean} italic Italic.
 * @returns {string} Key.
 */
export const fontKey = (typeface, bold, italic) => `${typeface}:${bold ? 'b' : ''}${italic ? 'i' : ''}`;

/**
 * All stored user fonts.
 * @returns {Promise<object[]>} Records.
 */
export async function listUserFonts() {
  try {
    const list = await run('readonly', (st) => st.getAll());
    return list ?? [...memory.values()];
  } catch {
    return [...memory.values()];
  }
}

/**
 * Stores a user font (replacing one with the same key).
 * @param {{typeface: number|string, bold: boolean, italic: boolean, fileName: string, bytes: ArrayBuffer,
 *   source: 'file'|'localFont'}} f Font.
 * @returns {Promise<object>} The stored record.
 */
export async function putUserFont(f) {
  const rec = { ...f, key: fontKey(f.typeface, f.bold, f.italic), addedAt: Date.now() };
  memory.set(rec.key, rec);
  try {
    await run('readwrite', (st) => st.put(rec));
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
  memory.delete(key);
  try {
    await run('readwrite', (st) => st.delete(key));
  } catch {
    // nothing stored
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
