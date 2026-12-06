# Third-party notices

neoPCL is licensed under the GNU Affero General Public License v3.0 or later (see `LICENSE`).
It contains the following third-party components. Each keeps its own license; all of them
allow redistribution as part of an AGPL-licensed work. The full license texts are in the files
named below.

neoPCL bundles no third-party code libraries: there are no npm dependencies and no vendored
code. JPEG images in PCL XL jobs are decoded by the browser (`createImageBitmap`).

## Liberation fonts (`assets/fonts/`)

Liberation Sans, Serif and Mono 2.1.5 (Regular, Bold, Italic, BoldItalic), used as substitutes
when a job selects a printer-resident font or a soft font it did not download. Copied unchanged
from https://github.com/liberationfonts/liberation-fonts (release 2.1.5); release and SHA-256
checksums are in `assets/fonts/SOURCE.md`.

| Part | Files | License | License text |
|---|---|---|---|
| Liberation Sans, Serif, Mono 2.1.5 | `assets/fonts/Liberation*.ttf` (12 files) | SIL Open Font License 1.1 | `assets/fonts/LICENSE` |

Digitized data copyright (c) 2010 Google Corporation, with Reserved Font Arimo, Tinos and
Cousine; copyright (c) 2012 Red Hat, Inc., with Reserved Font Name Liberation. The fonts are
not modified, so the Reserved Font Names do not restrict their use here.

## ICU character set mapping data

The EBCDIC code page tables `ebcdic-273.js`, `ebcdic-1141.js` and `ebcdic-500.js` in
`src/lib/codepages/tables/` are generated from the ICU `icu-data` mapping files. Unicode License
V3, text in `src/lib/codepages/tables/LICENSE-ICU-DATA.txt`; source files and revision in
`SOURCE.md` there.

## Unicode mapping tables (via Python codecs)

The code page tables `ibm-850.js`, `windows-1252.js` and `iso-8859-15.js` in
`src/lib/codepages/tables/` and the PCL symbol set tables in `src/lib/fonts/symbol-set-tables.js`
are generated from the codec tables of Python 3, which are derived from the Unicode
consortium's mapping files. They hold only character mappings (byte value → Unicode code
point), no code from Python.

## Not third-party

The interface icons, the neoPCL logos, app icons and favicon, and the language flags in
`src/viewer/assets/` were drawn for neoPCL or neoAFP (flags from the official geometry and
colors, see `src/viewer/assets/flags/SOURCE.md`) and fall under the project license.

## Used only locally, never shipped

GhostPCL and Ghostscript (AGPL) are used only on the developer's machine, as a test oracle and
to generate test jobs. No part of them, and none of their output, is part of neoPCL.
