<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/viewer/assets/logos/neopcl-logo-dark.svg">
    <img src="src/viewer/assets/logos/neopcl-logo.svg" alt="neoPCL" width="400">
  </picture>
</h1>

A modern, web-based viewer for PCL print jobs (PCL 5e and PCL 5c, PCL XL (PCL 6) up to class 3.0,
with PJL). Everything runs in the browser; files never leave your device — there is no server component, no upload and no
request to other sites.

Manual: [English](https://tpannes.github.io/neoPCL/manual/en.html) ·
[Deutsch](https://tpannes.github.io/neoPCL/manual/de.html), also in the menu of neoPCL

![neoPCL start page: the drop area for PCL files and the list of main features in the middle, sample thumbnails on the left and the empty details panel on the right](assets/screenshots/start-page.webp)

neoPCL is a sister project of [neoAFP](https://github.com/tpannes/neoAFP) and follows the same
approach: a DOM-free JavaScript library that reads and draws the job, and a thin viewer on top.

## How neoPCL is built

Like neoAFP, neoPCL is written 100 % by AI (Claude, Anthropic), guided by me, using spec-driven
development with GitHub Spec Kit: the specification comes first, then a technical plan and a list
of small, ordered tasks that are implemented one by one. Expectations in the tests are derived
from the published HP PCL and PJL references, not from what the code happens to do.

## Features (in progress)

- **Open PCL jobs** by dropping them onto the window or with the Open button; the content decides,
  not the file extension (`.pcl`, `.prn`, …). Large jobs (100 MB and more of raster data) open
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
- **Measure on the page**: drag a rectangle around an object and read its width and height in
  millimetres; the rectangle stays on the page and can be moved, resized and removed. A millimetre
  grid (graph paper with 1, 5 and 10 mm lines and centimetre numbers) can be laid over the pages,
  and the pointer position is shown in millimetres from the corner of the sheet.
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

## Screenshots

Click a picture to see it in full size. The jobs in the pictures were made for this page; all names,
addresses and numbers in them are invented.

| | |
|:---|:---|
| [![neoPCL with an energy statement: page 1 with a table and page 2 with a bar chart and a pie chart side by side, page thumbnails on the left, job details on the right](assets/screenshots/pages.webp)](assets/screenshots/pages.webp)<br>**Pages as printed.** A PCL 5c job printed on both sides: front and back of the sheet side by side, thumbnails on the left, and the job's PJL settings, fonts and macros on the right. | [![neoPCL with a poster for a lakeside walk: a picture of wind turbines at sunset, a large title, three colored circles with key figures and green hills](assets/screenshots/pcl-xl.webp)](assets/screenshots/pcl-xl.webp)<br>**PCL XL (PCL 6).** A poster in PCL XL with an image in a rounded clip path, a color gradient, curves and downloaded TrueType fonts. |
| [![The command list with the row Start Raster Graphics selected; beside it the offset, length, group, page and value of the command, a preview of the picture and the bytes in hexadecimal](assets/screenshots/commands.webp)](assets/screenshots/commands.webp)<br>**Inspect the commands.** A click on the picture of the page leads to the command that printed it, with its byte offset, decoded value, preview and bytes. | [![A page under a millimetre grid with centimetre numbers; one rectangle around a pie chart reads 56.8 × 56.8 mm, another around its legend 78.0 × 35.0 mm](assets/screenshots/measure.webp)](assets/screenshots/measure.webp)<br>**Measure on the page.** Rectangles dragged around objects show their size in millimetres; the millimetre grid lies over the pages. |
| [![The compare view with two versions of a statement side by side; changed prices, a removed row and a new date are marked on the pages and listed on the right](assets/screenshots/compare.webp)](assets/screenshots/compare.webp)<br>**Compare two jobs side by side.** Both versions of a page with every changed word marked, and the list of differences. Lines that only moved do not count when comparing by text. | [![The compare view with both pages on top of each other in gray; the changed numbers are colored and framed, a legend explains the colors](assets/screenshots/compare-overlay.webp)](assets/screenshots/compare-overlay.webp)<br>**Compare two jobs overlaid.** Both pages on top of each other: what is the same turns gray, what is only on one side or changed is shown in color. |
| [![Two pages with every occurrence of the word power highlighted in yellow and the current hit in orange; the search field shows hit 1 of 12](assets/screenshots/search.webp)](assets/screenshots/search.webp)<br>**Search the text.** Every hit is highlighted on the pages; the arrows lead from one to the next. | [![The Fonts dialog with a table of seven requested printer fonts such as Arial, Univers and Courier, the substitute each is drawn with, and buttons to add a font file or use an installed font](assets/screenshots/fonts.webp)](assets/screenshots/fonts.webp)<br>**Fonts under control.** Printer fonts that are not in the job are named with their substitutes, and can be replaced by a font file or an installed font. |
| [![A page whose picture ends halfway because the file is cut off; below it the log with an unknown escape sequence, an undefined macro, a missing font and the cut-off raster data](assets/screenshots/problems.webp)](assets/screenshots/problems.webp)<br>**Problems are reported.** A damaged job: the log names each problem with its byte offset and page, and everything that can be drawn is drawn. | [![The Export dialog set to all pages, PDF document, 150 dpi and Leave out blank pages](assets/screenshots/export.webp)](assets/screenshots/export.webp)<br>**Export pages.** Save the current page, all pages or a selection as PNG images or as one PDF document, on request without blank pages. |
| [![neoPCL in the dark theme with the menu open: eight languages, the themes System, Light and Dark, manual, release notes and About neoPCL](assets/screenshots/dark-mode.webp)](assets/screenshots/dark-mode.webp)<br>**Dark mode and eight languages.** The menu holds the language, the theme, the manual, the release notes and the information about neoPCL. | [![The compare view with a gray area over the statement date on both pages; the list on the right shows its position and size, and only the changed prices as differences](assets/screenshots/compare-areas.webp)](assets/screenshots/compare-areas.webp)<br>**Leave areas out of a comparison.** Dates and page counters always differ: a rectangle takes them out of the comparison, on all pages. |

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

## License

Copyright (C) 2026 Timo Pannes

neoPCL is free software: you can redistribute it and/or modify it under the terms of the GNU
Affero General Public License as published by the Free Software Foundation, either version 3
of the License, or (at your option) any later version (`AGPL-3.0-or-later`). It is distributed
in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty
of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

Third-party components keep their own licenses; see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md):

- Liberation Sans, Serif and Mono fonts (substitutes for printer fonts): SIL Open Font
  License 1.1
- EBCDIC code page tables from ICU data: Unicode License V3
- Other code page and symbol set tables from the Unicode mapping tables (via Python's codecs)

GhostPCL is not part of neoPCL in any form.
