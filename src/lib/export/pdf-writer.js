/**
 * Minimal PDF writer (ISO 32000-1): one page per rendered PCL page, each page one image at the
 * page's physical size. Black-and-white pages are stored as 1-bit DeviceGray images, all others
 * as 8-bit DeviceRGB; image data is compressed with FlateDecode via CompressionStream.
 *
 * The output contains only the rendered pixels: no text layer, no fonts, nothing from the job
 * beyond what is visible on the page.
 */

/**
 * @typedef {object} PdfPage
 * @property {number} width Image width in pixels.
 * @property {number} height Image height in pixels.
 * @property {Uint8ClampedArray|Uint8Array} pixels RGBA pixels.
 * @property {number} widthPt Page width in points (1/72 inch).
 * @property {number} heightPt Page height in points.
 */

const enc = new TextEncoder();

/**
 * Compresses bytes with zlib (FlateDecode).
 * @param {Uint8Array} data Bytes.
 * @returns {Promise<Uint8Array>} Compressed bytes.
 */
async function deflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Converts RGBA pixels to the smallest fitting image encoding.
 * @param {PdfPage} p Page.
 * @returns {{bits: 1|8, colorSpace: string, data: Uint8Array}} Image data.
 */
export function encodeImage(p) {
  const { width: w, height: h, pixels: px } = p;
  let bilevel = true;
  for (let i = 0; i < w * h * 4 && bilevel; i += 4) {
    const r = px[i];
    if (r !== px[i + 1] || r !== px[i + 2] || (r !== 0 && r !== 255)) bilevel = false;
  }
  if (bilevel) {
    const stride = (w + 7) >> 3;
    const data = new Uint8Array(stride * h).fill(0xff);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (px[(y * w + x) * 4] === 0) data[y * stride + (x >> 3)] &= ~(0x80 >> (x & 7));
      }
    }
    return { bits: 1, colorSpace: '/DeviceGray', data };
  }
  const data = new Uint8Array(w * h * 3);
  for (let i = 0, j = 0; i < w * h * 4; i += 4, j += 3) {
    data[j] = px[i];
    data[j + 1] = px[i + 1];
    data[j + 2] = px[i + 2];
  }
  return { bits: 8, colorSpace: '/DeviceRGB', data };
}

/**
 * Writes a PDF document.
 * @param {AsyncIterable<PdfPage>|Iterable<PdfPage>} pages Pages in order.
 * @param {{title?: string}} [o] Options.
 * @returns {Promise<Uint8Array>} PDF bytes.
 */
export async function writePdf(pages, o = {}) {
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  const offsets = [0];
  const push = (b) => {
    const u = typeof b === 'string' ? enc.encode(b) : b;
    chunks.push(u);
    size += u.length;
  };
  // object numbers: 1 catalog, 2 pages, 3 info, then 3 per page (page, content, image)
  const pageIds = [];
  const begin = (id) => {
    offsets[id] = size;
    push(`${id} 0 obj\n`);
  };
  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  let next = 4;
  for await (const p of pages) {
    const pageId = next++;
    const contentId = next++;
    const imageId = next++;
    pageIds.push(pageId);
    const img = encodeImage(p);
    const data = await deflate(img.data);
    const wPt = num(p.widthPt);
    const hPt = num(p.heightPt);
    begin(pageId);
    push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`);
    const content = enc.encode(`q ${wPt} 0 0 ${hPt} 0 0 cm /Im0 Do Q\n`);
    begin(contentId);
    push(`<< /Length ${content.length} >>\nstream\n`);
    push(content);
    push('\nendstream\nendobj\n');
    begin(imageId);
    push(`<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace ${img.colorSpace} /BitsPerComponent ${img.bits} /Filter /FlateDecode /Length ${data.length} >>\nstream\n`);
    push(data);
    push('\nendstream\nendobj\n');
  }
  begin(1);
  push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin(2);
  push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>\nendobj\n`);
  begin(3);
  push(`<< /Producer (neoPCL) /Title ${pdfString(o.title ?? 'neoPCL export')} >>\nendobj\n`);
  const xref = size;
  push(`xref\n0 ${next}\n0000000000 65535 f \n`);
  for (let id = 1; id < next; id++) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${next} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/**
 * Formats a number for PDF (at most 3 decimals).
 * @param {number} v Value.
 * @returns {string} Text.
 */
function num(v) {
  return String(Math.round(v * 1000) / 1000);
}

/**
 * Writes a PDF literal string with ASCII only (other characters become `?`).
 * @param {string} s Text.
 * @returns {string} `(…)`.
 */
function pdfString(s) {
  return `(${s.replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, (c) => `\\${c}`)})`;
}
