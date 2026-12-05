/**
 * Opening files: the Open button's file chooser, dropping files anywhere on the window and
 * files opened with the installed app (FR-001, FR-002). Any file can be chosen; the library decides by content whether it is PCL.
 */

import { el } from './dom.js';

/**
 * Shows the file chooser.
 * @param {(files: File[]) => void} onFiles Called with the chosen files.
 * @returns {void}
 */
export function pickFiles(onFiles) {
  const input = el('input', { attrs: { type: 'file', multiple: '' } });
  input.addEventListener('change', () => {
    if (input.files?.length) onFiles([...input.files]);
  });
  input.click();
}

/**
 * Accepts files dropped onto the window and shows a hint while dragging.
 * @param {HTMLElement} root Element covering the window.
 * @param {(files: File[]) => void} onFiles Called with the dropped files.
 * @param {() => HTMLElement} makeOverlay Creates the hint shown while dragging.
 * @returns {void}
 */
export function enableDrop(root, onFiles, makeOverlay) {
  let overlay = null;
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  root.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    if (!overlay) {
      overlay = makeOverlay();
      document.body.append(overlay);
    }
  });
  root.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  root.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0 && overlay) {
      overlay.remove();
      overlay = null;
    }
  });
  root.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay?.remove();
    overlay = null;
    const files = [...(e.dataTransfer.files ?? [])];
    if (files.length) onFiles(files);
  });
}

/**
 * Receives the files the installed app was launched with (double-click on a .pcl file or
 * "Open with", see the file_handlers in manifest.webmanifest). Only Chromium browsers have a
 * launch queue; elsewhere this does nothing.
 * @param {(files: File[]) => void} onFiles Called with the files of a launch.
 * @returns {void}
 */
export function onLaunchFiles(onFiles) {
  if (!('launchQueue' in window)) return;
  window.launchQueue.setConsumer(async (params) => {
    if (!params.files?.length) return;
    onFiles(await Promise.all(params.files.map((handle) => handle.getFile())));
  });
}
