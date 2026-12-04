/**
 * Byte sources: a small common interface for reading parts of a file, whether it is a browser
 * File/Blob, a byte array in memory or (in tests) a file on disk.
 *
 * Reading in parts matters because print jobs can be hundreds of megabytes; the library never
 * needs the whole job in memory at once (research R4).
 *
 * A ByteSource is a plain object `{ name, size, read(offset, length) }`; `read` returns a
 * Promise of a Uint8Array with at most `length` bytes (fewer at the end, empty past the end).
 */

/**
 * @typedef {object} ByteSource
 * @property {string} name File name shown to the user.
 * @property {number} size Total number of bytes.
 * @property {(offset: number, length: number) => Promise<Uint8Array>} read Reads bytes.
 */

/**
 * Limits a requested range to the bytes that exist.
 * @param {number} size Total size of the source.
 * @param {number} offset Requested start.
 * @param {number} length Requested number of bytes.
 * @returns {[number, number]} Start and end (exclusive) inside the source.
 */
function clampRange(size, offset, length) {
  if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(length) || length < 0) {
    throw new RangeError(`invalid range: offset ${offset}, length ${length}`);
  }
  const start = Math.min(offset, size);
  return [start, Math.min(size, start + length)];
}

/**
 * Wraps bytes that are already in memory.
 * @param {Uint8Array} bytes File content.
 * @param {string} [name] File name.
 * @returns {ByteSource} Source reading from the array (returns views, no copies).
 */
export function fromBytes(bytes, name = 'memory.pcl') {
  return {
    name,
    size: bytes.length,
    async read(offset, length) {
      const [start, end] = clampRange(bytes.length, offset, length);
      return bytes.subarray(start, end);
    },
  };
}

/**
 * Wraps a browser Blob or File.
 * @param {Blob} blob The file.
 * @param {string} [name] File name (defaults to the File's name).
 * @returns {ByteSource} Source reading slices of the blob.
 */
export function fromBlob(blob, name = /** @type {any} */ (blob).name ?? 'file.pcl') {
  return {
    name,
    size: blob.size,
    async read(offset, length) {
      const [start, end] = clampRange(blob.size, offset, length);
      return new Uint8Array(await blob.slice(start, end).arrayBuffer());
    },
  };
}

/**
 * Opens a file on disk (Node.js only; used by tests).
 * @param {string} path File path.
 * @returns {Promise<ByteSource & {close: () => Promise<void>}>} Source; call close() when done.
 */
export async function fromNodeFile(path) {
  const { open } = await import('node:fs/promises');
  const { basename } = await import('node:path');
  const handle = await open(path, 'r');
  const { size } = await handle.stat();
  return {
    name: basename(path),
    size,
    async read(offset, length) {
      const [start, end] = clampRange(size, offset, length);
      const buffer = new Uint8Array(end - start);
      let done = 0;
      while (done < buffer.length) {
        const { bytesRead } = await handle.read(buffer, done, buffer.length - done, start + done);
        if (bytesRead === 0) break;
        done += bytesRead;
      }
      return done === buffer.length ? buffer : buffer.subarray(0, done);
    },
    close: () => handle.close(),
  };
}
