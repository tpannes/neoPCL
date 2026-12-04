/**
 * Saving files the viewer creates (exported pages) through a temporary download link.
 */

/**
 * Offers a file to save.
 * @param {Blob} blob File content.
 * @param {string} name File name.
 * @returns {void}
 */
export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
