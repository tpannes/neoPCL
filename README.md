# neoPCL

A modern, web-based viewer for PCL print jobs (PCL 5e and PCL 5c, PCL XL (PCL 6) up to class 3.0,
with PJL). Everything runs in the browser; files never leave your device — there is no server component, no upload and no
request to other sites.

neoPCL is a sister project of [neoAFP](https://github.com/tpannes/neoAFP) and follows the same
approach: a DOM-free JavaScript library that reads and draws the job, and a thin viewer on top.

## How neoPCL is built

Like neoAFP, neoPCL is written 100 % by AI (Claude, Anthropic), guided by me, using spec-driven
development with GitHub Spec Kit: the specification comes first, then a technical plan and a list
of small, ordered tasks that are implemented one by one. Expectations in the tests are derived
from the published HP PCL and PJL references, not from what the code happens to do.

## Features (in progress)

- **Open PCL jobs** by dropping them onto the window or with the Open button; the content decides,
  not the file extension (`.pcl`, `.prn`, …). Large jobs (40 MB and more of raster data) open
  quickly; only the pages you look at are drawn.
- **See the pages as the printer prints them**: downloaded bitmap and TrueType soft fonts, raster
  images with every compression method, rectangles, patterns, macros and overlays, PCL 5c color,
  transparency and raster operations.
- **PCL XL (PCL 6)** jobs from current Windows and macOS drivers: paths, clipping, raster
  operations, images and raster patterns (uncompressed, RLE, JPEG, delta row), downloaded bitmap
  and TrueType fonts, printer fonts selected by name, user-defined streams and PCL 5 passthrough.
  Jobs that switch between PCL 5 and PCL XL show all pages in job order, each page in its own
  language.
- **Missing fonts are named**: when a job selects a font it does not download, neoPCL tells you
  which font was requested and which substitute it uses; you can add your own font files.
- **Measure on the page**: a millimetre grid (graph paper with 1, 5 and 10 mm lines and
  centimetre numbers) can be laid over the pages, and the pointer position is shown in
  millimetres from the corner of the sheet.
- **Inspect the commands**: every PJL command, PCL escape sequence and PCL XL operator with its
  byte offset, decoded values and the hex of its data, previews of glyphs, images and patterns,
  and the way from a mark on the page to its command and back.
- **Problems are reported**, never hidden: unknown or damaged commands appear in the log with
  their byte offset (for PCL XL with the error names of the reference), and the rest of the page
  is drawn.
- **Search the text**, also in EBCDIC jobs; the code page is chosen per job and can be changed per
  font. In PCL XL jobs, text in fonts that carry only glyph numbers cannot be searched; these
  fonts are named.
- **Eight interface languages**: English, German, French, Spanish, Italian, Dutch, Chinese
  (simplified) and Japanese.

## Supported formats

| Format | Shown | Not shown |
|---|---|---|
| PCL 5e, PCL 5c | Text, soft fonts, raster, rectangles and patterns, macros, color, HP-GL/2 | — |
| PCL XL (PCL 6), classes 1.1–3.0, binary binding | Pages, fonts, images, streams, PCL 5 passthrough | ASCII binding (reported), dither matrices and other print-quality settings (reported) |
| PJL | Job settings (copies, duplex, paper), language switches | Status readback |
| PostScript, PDF and other languages | — | Recognised and named |

## Install as an app

In Chrome, Edge and Brave on the desktop, neoPCL can be installed as an app: open neoPCL and
choose **Install neoPCL** in the browser menu (in Chrome under *Cast, save and share*) or click
the install icon in the address bar. neoPCL then has its own window and appears among your
programs. Double-click a `.pcl` file, or use *Open with → neoPCL*, and it opens in a new neoPCL
window; the browser asks once whether neoPCL may open these files. The files are read on your
device as before, and the app always loads the current version of neoPCL. Safari and Firefox
cannot associate file types with web apps; there, drop the files onto the window or use the Open
buttons.

## Privacy

Print jobs contain personal and confidential data. neoPCL processes them only on your device: the
page loads its own files and nothing else; the job is never uploaded or stored. Only your
preferences (language, theme, view settings, fonts you add) are kept in your browser.

## Run and test

neoPCL has no build step and no dependencies. Any static web server works, for example:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. You need Node.js 24 or newer for the tests. To run the tests:

```bash
node --test tests/
```

`tools/`, `package.json` and the sample jobs are not part of the repository.

## License

neoPCL is free software under the GNU Affero General Public License v3.0 or later
(`AGPL-3.0-or-later`); see [LICENSE](LICENSE). Code page tables are derived from ICU data
(Unicode License V3) and the Unicode mapping tables. GhostPCL is not part of neoPCL in any form.
