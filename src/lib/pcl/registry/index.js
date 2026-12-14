/**
 * Command registry: every PCL 5e/5c escape sequence and control code neoPCL knows, with its
 * name, its group in the command inspector, whether it carries a data block, and where the HP
 * reference defines it (Principle I).
 *
 * References: "IG" is the HP PCL Implementor's Guide, version 6.0 (5/01/95), cited as
 * chapter-page (e.g. "IG 8-8"); its chapters are in _public_documentation/ (local only). Codes
 * marked `obsolete` are listed in chapter 20 ("Obsolete Codes"); they are recognized, shown in
 * the inspector and otherwise ignored, as current printers do.
 *
 * Later HP references are cited as "C5TRM" (PCL 5 Color Technical Reference Manual) and "CG"
 * (PCL 5 Comparison Guide). Commands that no HP reference at hand describes, but that printers
 * implement with a data block, are taken from PCLParaphernalia (public domain, file
 * PCLComplexSeqs.cs) and marked `source: 'external'`: without them the data block would be
 * read as PCL. The same applies to Custom Paper Width/Length (`Esc&f#I`, `Esc&f#J`), which the
 * custom page sizes of `Esc&l#A` need.
 *
 * Keys: a parameterized sequence `Esc&l2A` has the key "&lA" (parameterized character, group
 * character, upper-case parameter character); `Esc(#X` has "(X"; two-character sequences like
 * `Esc E` have the key "E". Symbol set selections `Esc(<value><letter>` use the key "(ID".
 */

/**
 * @typedef {object} RegistryEntry
 * @property {number} id Index in REGISTRY.
 * @property {string} key Lookup key (see above).
 * @property {string} sequence Readable form, e.g. "Esc&l#A".
 * @property {string} name English name.
 * @property {string} group Inspector group: job, page, cursor, text, font, softfont, symbolset,
 *   macro, raster, area, printmodel, color, hpgl, status, misc, obsolete, control.
 * @property {string|null} dataKind Kind of the data block that follows, or null.
 * @property {boolean} [absLength] The sign of the value field is ignored for the data length.
 * @property {string} spec Reference section.
 * @property {Record<number,string>} [values] Meaning of enumerated values.
 * @property {string} [unit] Unit of the value.
 * @property {string} [source] 'reference' (default), 'oracle' or 'external' (see above).
 */

const PAGE_SIZES = {
  1: 'Executive', 2: 'Letter', 3: 'Legal', 4: 'US EDP', 5: 'European EDP', 6: 'Ledger', 7: 'US Government Letter',
  8: 'US Government Legal', 9: 'Folio', 10: 'Foolscap', 11: 'Ledger', 12: 'ANSI C', 13: 'ANSI D', 14: 'ANSI E',
  15: 'Statement', 17: '16K', 18: 'JIS Executive', 19: '8K', 20: 'A10', 21: 'A9', 22: 'A8', 23: 'A7', 24: 'A6',
  25: 'A5', 26: 'A4', 27: 'A3', 28: 'A2', 29: 'A1', 30: 'A0', 31: '2A0', 32: '4A0', 40: 'JIS B10', 41: 'JIS B9',
  42: 'JIS B8', 43: 'JIS B7', 44: 'JIS B6', 45: 'JIS B5', 46: 'JIS B4', 47: 'JIS B3', 48: 'JIS B2', 49: 'JIS B1',
  50: 'JIS B0', 60: 'ISO B10', 61: 'ISO B9', 62: 'ISO B8', 63: 'ISO B7', 64: 'ISO B6', 65: 'ISO B5', 66: 'ISO B4',
  67: 'ISO B3', 68: 'ISO B2', 69: 'ISO B1', 70: 'ISO B0', 71: 'Hagaki postcard', 72: 'Oufuku-Hagaki',
  73: 'A6 card', 74: 'Index card 4x6', 75: 'Index card 5x8', 78: 'Index card 3x5', 80: 'Monarch envelope',
  81: 'Commercial 10 envelope', 82: 'Catalog 1 envelope', 90: 'DL envelope', 91: 'C5 envelope', 92: 'C6 envelope',
  93: 'C4 envelope', 100: 'B5 envelope', 101: 'Custom', 102: 'Commercial 9 envelope', 103: 'Commercial 11 envelope',
  104: 'Letter envelope', 105: 'US C5 envelope', 106: 'Postfix envelope', 107: 'Custom envelope', 108: 'Custom card',
  109: 'Baronial 5.5 envelope', 110: 'Japanese Long #3 envelope', 111: 'Japanese Long #4 envelope',
  [-81]: 'Commercial 10 envelope, widthwise', [-90]: 'DL envelope, widthwise',
};

/** Raw table: [key, name, group, spec, options]. */
const TABLE = [
  // Control codes (IG chapter 5, text processing)
  ['<NUL>', 'Null', 'control', 'IG 5-6'],
  ['<BEL>', 'Bell', 'control', 'IG 5-4'],
  ['<BS>', 'Backspace', 'control', 'IG 5-4'],
  ['<HT>', 'Horizontal Tab', 'control', 'IG 5-5'],
  ['<LF>', 'Line Feed', 'control', 'IG 5-6'],
  ['<VT>', 'Vertical Tab', 'obsolete', 'IG 20-3'],
  ['<FF>', 'Form Feed', 'control', 'IG 5-5'],
  ['<CR>', 'Carriage Return', 'control', 'IG 5-4'],
  ['<SO>', 'Shift Out (Secondary Font)', 'control', 'IG 9-7'],
  ['<SI>', 'Shift In (Primary Font)', 'control', 'IG 9-7'],
  ['<SP>', 'Space', 'control', 'IG 5-6'],
  ['TEXT', 'Text', 'text', 'IG 5-1'],

  // Job control (IG chapters 2 and 6)
  ['%X', 'Universal Exit Language', 'job', 'IG 2-6'],
  ['E', 'Reset', 'job', 'IG 6-2'],
  ['&lX', 'Number of Copies', 'job', 'IG 6-8'],
  ['&lS', 'Simplex/Duplex Print', 'job', 'IG 6-4', { values: { 0: 'Simplex', 1: 'Duplex, long-edge binding', 2: 'Duplex, short-edge binding' } }],
  ['&aG', 'Duplex Page Side Selection', 'job', 'IG 6-4', { values: { 0: 'Next side', 1: 'Front side', 2: 'Back side' } }],
  ['&lU', 'Left Offset Registration', 'job', 'IG 6-6', { unit: 'decipoints' }],
  ['&lZ', 'Top Offset Registration', 'job', 'IG 6-6', { unit: 'decipoints' }],
  ['&lT', 'Job Separation', 'job', 'IG 6-3'],
  ['&lG', 'Output Bin', 'job', 'IG 6-4'],
  ['&uD', 'Unit of Measure', 'job', 'IG 6-9', { unit: 'units per inch' }],
  ['&lM', 'Media Type', 'job', 'IG 6-15'],
  ['&bW', 'Peripheral Configuration', 'job', 'IG 6-10', { dataKind: 'binary' }],
  ['&bT', 'Dry Timer', 'job', 'IG 6-13'],
  ['*bB', 'Gray Balance', 'job', 'IG 6-13'],
  ['*oD', 'Color Raster Graphics Depletion', 'job', 'IG 6-13'],
  ['*oM', 'Print Quality', 'job', 'IG 6-14'],
  ['*oQ', 'Mechanical Print Quality', 'job', 'IG 6-14'],
  ['*oW', 'Driver Function Configuration', 'job', 'IG 6-17', { dataKind: 'binary' }],
  ['&iW', 'Underware Function Configuration', 'job', 'IG 6-20', { dataKind: 'binary' }],
  ['&aN', 'Negative Motion', 'job', 'IG 6-8'],
  ['&aW', 'Define Logical Page', 'page', 'PCLParaphernalia (PCLComplexSeqs.cs)', { dataKind: 'logicalPage', source: 'external' }],
  ['z', 'Self Test', 'status', 'IG 6-12'],
  ['(@', 'Designate Primary Font', 'font', 'IG 6-16'],
  [')@', 'Designate Secondary Font', 'font', 'IG 6-16'],

  // Page control (IG chapter 7)
  ['&lA', 'Page Size', 'page', 'IG 7-4', { values: PAGE_SIZES }],
  ['&lH', 'Paper Source', 'page', 'IG 7-8', { values: { 0: 'Eject page', 1: 'Main tray', 2: 'Manual feed', 3: 'Manual envelope feed', 4: 'Alternate tray', 5: 'Optional large tray', 6: 'Envelope feeder', 7: 'Auto select', 8: 'Tray 1' } }],
  ['&lP', 'Page Length', 'page', 'IG 7-3', { unit: 'lines' }],
  ['&fF', 'Media Eject Length', 'page', 'IG 7-6'],
  ['&fG', 'Page Width', 'page', 'IG 7-7'],
  ['&fI', 'Custom Paper Width', 'page', 'PCLParaphernalia (PCLComplexSeqs.cs)', { unit: 'decipoints', source: 'external' }],
  ['&fJ', 'Custom Paper Length', 'page', 'PCLParaphernalia (PCLComplexSeqs.cs)', { unit: 'decipoints', source: 'external' }],
  ['&lO', 'Orientation', 'page', 'IG 7-11', { values: { 0: 'Portrait', 1: 'Landscape', 2: 'Reverse portrait', 3: 'Reverse landscape' } }],
  ['&aP', 'Print Direction', 'page', 'IG 7-12', { unit: 'degrees' }],
  ['&cT', 'Text Path Direction', 'page', 'IG 7-16'],
  ['&kH', 'Horizontal Motion Index (HMI)', 'page', 'IG 7-14', { unit: '1/120 inch' }],
  ['&lC', 'Vertical Motion Index (VMI)', 'page', 'IG 7-15', { unit: '1/48 inch' }],
  ['&lD', 'Line Spacing', 'page', 'IG 7-15', { unit: 'lines per inch' }],
  ['&aL', 'Left Margin', 'page', 'IG 7-20', { unit: 'columns' }],
  ['&aM', 'Right Margin', 'page', 'IG 7-20', { unit: 'columns' }],
  ['9', 'Clear Horizontal Margins', 'page', 'IG 7-20'],
  ['&lE', 'Top Margin', 'page', 'IG 7-21', { unit: 'lines' }],
  ['&lF', 'Text Length', 'page', 'IG 7-21', { unit: 'lines' }],
  ['&lL', 'Perforation Skip', 'page', 'IG 7-22', { values: { 0: 'Disable', 1: 'Enable' } }],

  // Cursor positioning (IG chapter 8)
  ['&aC', 'Horizontal Cursor Position (Columns)', 'cursor', 'IG 8-8', { unit: 'columns' }],
  ['&aH', 'Horizontal Cursor Position (Decipoints)', 'cursor', 'IG 8-7', { unit: 'decipoints' }],
  ['*pX', 'Horizontal Cursor Position (PCL Units)', 'cursor', 'IG 8-8', { unit: 'PCL units' }],
  ['&aR', 'Vertical Cursor Position (Rows)', 'cursor', 'IG 8-9', { unit: 'rows' }],
  ['&aV', 'Vertical Cursor Position (Decipoints)', 'cursor', 'IG 8-10', { unit: 'decipoints' }],
  ['*pY', 'Vertical Cursor Position (PCL Units)', 'cursor', 'IG 8-10', { unit: 'PCL units' }],
  ['=', 'Half Line Feed', 'cursor', 'IG 20-3', { group: 'obsolete' }],
  ['&fS', 'Push/Pop Cursor Position', 'cursor', 'IG 8-11', { values: { 0: 'Push', 1: 'Pop' } }],

  // Text processing (IG chapter 5)
  ['&kG', 'Line Termination', 'text', 'IG 5-7', { values: { 0: 'CR=CR, LF=LF, FF=FF', 1: 'CR=CR+LF, LF=LF, FF=FF', 2: 'CR=CR, LF=CR+LF, FF=CR+FF', 3: 'CR=CR+LF, LF=CR+LF, FF=CR+FF' } }],
  ['&dD', 'Enable Underline', 'text', 'IG 5-12', { values: { 0: 'Fixed', 3: 'Floating' } }],
  ['&d@', 'Disable Underline', 'text', 'IG 5-12'],
  ['&pX', 'Transparent Print Data', 'text', 'IG 5-11', { dataKind: 'text' }],
  ['&pW', 'Escapement Encapsulated Text', 'text', 'IG 5-14', { dataKind: 'eet', absLength: true }],
  ['&sC', 'End-of-Line Wrap', 'text', 'IG 5-13', { values: { 0: 'Enable', 1: 'Disable' } }],
  ['&tP', 'Text Parsing Method', 'text', 'IG 5-17', { values: { 0: '1-byte', 1: '1-byte', 2: 'strict 2-byte', 21: '1/2-byte Asian 7-bit', 31: 'Shift-JIS', 38: '1/2-byte Asian 8-bit', 83: 'UTF-8', 1008: 'UTF-8' } }],
  ['Y', 'Display Functions On', 'text', 'IG 5-11'],
  ['Z', 'Display Functions Off', 'text', 'IG 5-11'],

  // Font selection (IG chapter 9)
  ['(ID', 'Primary Symbol Set', 'font', 'IG 9-8'],
  [')ID', 'Secondary Symbol Set', 'font', 'IG 9-8'],
  ['(sP', 'Primary Spacing', 'font', 'IG 9-17', { values: { 0: 'Fixed', 1: 'Proportional' } }],
  [')sP', 'Secondary Spacing', 'font', 'IG 9-17', { values: { 0: 'Fixed', 1: 'Proportional' } }],
  ['(sH', 'Primary Pitch', 'font', 'IG 9-18', { unit: 'characters per inch' }],
  [')sH', 'Secondary Pitch', 'font', 'IG 9-18', { unit: 'characters per inch' }],
  ['(sV', 'Primary Height', 'font', 'IG 9-19', { unit: 'points' }],
  [')sV', 'Secondary Height', 'font', 'IG 9-19', { unit: 'points' }],
  ['(sS', 'Primary Style', 'font', 'IG 9-20'],
  [')sS', 'Secondary Style', 'font', 'IG 9-20'],
  ['(sB', 'Primary Stroke Weight', 'font', 'IG 9-22'],
  [')sB', 'Secondary Stroke Weight', 'font', 'IG 9-22'],
  ['(sT', 'Primary Typeface', 'font', 'IG 9-23'],
  [')sT', 'Secondary Typeface', 'font', 'IG 9-23'],
  ['(X', 'Primary Font Selection by ID', 'font', 'IG 9-43'],
  [')X', 'Secondary Font Selection by ID', 'font', 'IG 9-43'],
  ['&kS', 'Primary and Secondary Pitch Mode', 'obsolete', 'IG 20-24'],
  ['(sQ', 'Primary Font Quality', 'obsolete', 'IG 20-25'],
  [')sQ', 'Secondary Font Quality', 'obsolete', 'IG 20-25'],
  ['(sU', 'Primary Font Placement', 'obsolete', 'IG 20-25'],
  [')sU', 'Secondary Font Placement', 'obsolete', 'IG 20-25'],

  // Soft fonts (IG chapters 10 and 11)
  ['*cD', 'Font ID', 'softfont', 'IG 10-3'],
  ['*cF', 'Font Control', 'softfont', 'IG 10-39', { values: { 0: 'Delete all soft fonts', 1: 'Delete temporary soft fonts', 2: 'Delete soft font (ID)', 3: 'Delete character (ID, code)', 4: 'Make font temporary', 5: 'Make font permanent', 6: 'Copy/assign current font' } }],
  [')sW', 'Font Header', 'softfont', 'IG 10-4', { dataKind: 'fontHeader' }],
  ['*cE', 'Character Code', 'softfont', 'IG 11-3'],
  ['(sW', 'Character Descriptor and Data', 'softfont', 'IG 11-4', { dataKind: 'charDescriptor' }],

  // Symbol sets (IG chapter 12)
  ['*cR', 'Symbol Set ID Code', 'symbolset', 'IG 12-5'],
  ['(fW', 'Define Symbol Set', 'symbolset', 'IG 12-6', { dataKind: 'symbolSet' }],
  ['*cS', 'Symbol Set Control', 'symbolset', 'IG 12-11', { values: { 0: 'Delete all temporary and permanent', 1: 'Delete all temporary', 2: 'Delete current', 4: 'Make current temporary', 5: 'Make current permanent' } }],

  // Raster graphics (IG chapter 13)
  ['*rA', 'Start Raster Graphics', 'raster', 'IG 13-5', { values: { 0: 'At left graphics margin (x = 0)', 1: 'At current cursor position', 2: 'Scale mode, at x = 0', 3: 'Scale mode, at cursor' } }],
  ['*rC', 'End Raster Graphics', 'raster', 'IG 13-6'],
  ['*rB', 'End Raster Graphics (old)', 'raster', 'IG 20-14'],
  ['*tR', 'Raster Graphics Resolution', 'raster', 'IG 13-6', { unit: 'dots per inch' }],
  ['*rF', 'Raster Graphics Presentation', 'raster', 'IG 13-7', { values: { 0: 'Follow orientation', 3: 'Physical page (width of the page)' } }],
  ['*rS', 'Source Raster Width', 'raster', 'IG 13-8', { unit: 'pixels' }],
  ['*rT', 'Source Raster Height', 'raster', 'IG 13-9', { unit: 'rows' }],
  ['*bY', 'Raster Y Offset', 'raster', 'IG 13-9', { unit: 'rows' }],
  ['*bM', 'Compression Method', 'raster', 'IG 13-12', { values: { 0: 'Unencoded', 1: 'Run-length', 2: 'TIFF (PackBits)', 3: 'Delta row', 5: 'Adaptive', 9: 'Replacement delta row', 10: 'Near-lossless RGB (CUPS)' } }],
  ['*bV', 'Transfer Raster by Plane', 'raster', 'IG 13-10', { dataKind: 'raster' }],
  ['*bW', 'Transfer Raster by Row/Block', 'raster', 'IG 13-11', { dataKind: 'raster' }],
  ['*bS', 'Seed Row Source', 'raster', 'IG 13-21'],
  ['*tH', 'Destination Raster Width', 'raster', 'IG 13-22', { unit: 'decipoints' }],
  ['*tV', 'Destination Raster Height', 'raster', 'IG 13-22', { unit: 'decipoints' }],
  ['*tK', 'Scale Algorithm', 'raster', 'IG 13-23'],
  ['*bX', 'Raster X Offset', 'obsolete', 'IG 20-14'],

  // Color (IG chapters 14 and 15)
  ['*rU', 'Simple Color', 'color', 'IG 14-13', { values: { '-4': 'KCMY palette', '-3': 'CMY palette', 1: 'Black and white', 3: 'RGB palette' } }],
  ['*vW', 'Configure Image Data (CID)', 'color', 'IG 14-15', { dataKind: 'cid', absLength: true }],
  ['*vA', 'Color Component 1', 'color', 'IG 14-36'],
  ['*vB', 'Color Component 2', 'color', 'IG 14-36'],
  ['*vC', 'Color Component 3', 'color', 'IG 14-36'],
  ['*vI', 'Assign Color Index', 'color', 'IG 14-36'],
  ['*pP', 'Push/Pop Palette', 'color', 'IG 14-37', { values: { 0: 'Push', 1: 'Pop' } }],
  ['&pS', 'Select Palette', 'color', 'IG 14-39'],
  ['&pI', 'Palette Control ID', 'color', 'IG 14-39'],
  ['&pC', 'Palette Control', 'color', 'IG 14-40', { values: { 0: 'Delete all palettes except active', 1: 'Delete all palettes in the stack', 2: 'Delete palette (ID)', 6: 'Copy active palette to ID' } }],
  ['*vS', 'Foreground Color', 'color', 'IG 14-41'],
  ['*tJ', 'Render Algorithm', 'color', 'IG 14-42'],
  ['*mW', 'Download Dither Matrix', 'color', 'IG 14-44', { dataKind: 'binary', absLength: true }],
  ['*lW', 'Color Lookup Tables', 'color', 'IG 14-48', { dataKind: 'binary', absLength: true }],
  ['*tI', 'Gamma Correction', 'color', 'IG 14-49'],
  ['*iW', 'Viewing Illuminant', 'color', 'IG 14-50', { dataKind: 'binary', absLength: true }],
  ['&lB', 'Monochrome Print Mode (IG 6.0 code)', 'color', 'IG 14-51'],
  ['*oA', 'Finish Mode (IG 6.0 code)', 'color', 'IG 14-51'],
  ['&bM', 'Monochrome Print Mode', 'color', 'C5TRM 4-18', { values: { 0: 'Print in mixed render algorithm mode', 1: 'Print using gray-scale equivalent' } }],
  ['&bF', 'Finish Mode', 'job', 'CG 2-117', { values: { 0: 'Matte finish', 1: 'Glossy finish' } }],
  ['*dW', 'Palette Configuration', 'color', 'PCLParaphernalia (PCLComplexSeqs.cs)', { dataKind: 'binary', source: 'external' }],
  ['*gW', 'Configure Raster Data', 'color', 'IG 15-2', { dataKind: 'crd', absLength: true }],

  // Print model and area fill (IG chapter 16)
  ['*lO', 'Logical Operation (ROP3)', 'printmodel', 'IG 16-5'],
  ['*vN', 'Source Transparency Mode', 'printmodel', 'IG 16-10', { values: { 0: 'Transparent', 1: 'Opaque' } }],
  ['*vO', 'Pattern Transparency Mode', 'printmodel', 'IG 16-10', { values: { 0: 'Transparent', 1: 'Opaque' } }],
  ['*lR', 'Pixel Placement', 'printmodel', 'IG 16-14'],
  ['*vT', 'Select Current Pattern', 'printmodel', 'IG 16-16', { values: { 0: 'Solid (foreground color)', 1: 'Solid white', 2: 'Shading', 3: 'Cross-hatch', 4: 'User-defined' } }],
  ['*cG', 'Area Fill ID / Pattern ID', 'area', 'IG 16-16'],
  ['*cW', 'Download Pattern', 'area', 'IG 16-18', { dataKind: 'pattern' }],
  ['*cQ', 'Pattern Control', 'area', 'IG 16-20', { values: { 0: 'Delete all patterns', 1: 'Delete temporary patterns', 2: 'Delete pattern (ID)', 4: 'Make temporary', 5: 'Make permanent' } }],
  ['*pR', 'Pattern Reference Point', 'area', 'IG 16-21', { values: { 0: 'Rotate with orientation', 1: 'Fixed' } }],
  ['*cA', 'Rectangle Width (PCL Units)', 'area', 'IG 16-22', { unit: 'PCL units' }],
  ['*cB', 'Rectangle Height (PCL Units)', 'area', 'IG 16-22', { unit: 'PCL units' }],
  ['*cH', 'Rectangle Width (Decipoints)', 'area', 'IG 16-23', { unit: 'decipoints' }],
  ['*cV', 'Rectangle Height (Decipoints)', 'area', 'IG 16-23', { unit: 'decipoints' }],
  ['*cP', 'Fill Rectangular Area', 'area', 'IG 16-23', { values: { 0: 'Solid (foreground)', 1: 'Erase (white)', 2: 'Shaded fill', 3: 'Cross-hatch fill', 4: 'User-defined pattern', 5: 'Current pattern' } }],
  ['*lP', 'Define Clip Mask', 'printmodel', 'IG 16-26'],

  // HP-GL/2 (IG chapter 17)
  ['%B', 'Enter HP-GL/2 Mode', 'hpgl', 'IG 17-2', { values: { 0: 'Pen at previous HP-GL/2 position', 1: 'Pen at current PCL cursor', 2: 'Pen at previous HP-GL/2 position (PCL coordinates)', 3: 'Pen at current PCL cursor (PCL coordinates)' } }],
  ['%A', 'Enter PCL Mode', 'hpgl', 'IG 17-5', { values: { 0: 'Cursor at previous PCL position', 1: 'Cursor at current HP-GL/2 pen' } }],
  ['HPGL', 'HP-GL/2 Block', 'hpgl', 'IG 17-1'],
  ['*cK', 'HP-GL/2 Plot Horizontal Size', 'hpgl', 'IG 17-15'],
  ['*cL', 'HP-GL/2 Plot Vertical Size', 'hpgl', 'IG 17-15'],
  ['*cT', 'Set Picture Frame Anchor Point', 'hpgl', 'IG 17-9'],
  ['*cX', 'Horizontal Picture Frame Size', 'hpgl', 'IG 17-10', { unit: 'decipoints' }],
  ['*cY', 'Vertical Picture Frame Size', 'hpgl', 'IG 17-10', { unit: 'decipoints' }],

  // Macros (IG chapter 18)
  ['&fY', 'Macro ID', 'macro', 'IG 18-7'],
  ['&fX', 'Macro Control', 'macro', 'IG 18-7', { values: { 0: 'Start macro definition', 1: 'Stop macro definition', 2: 'Execute macro', 3: 'Call macro', 4: 'Enable overlay', 5: 'Disable overlay', 6: 'Delete all macros', 7: 'Delete temporary macros', 8: 'Delete macro (ID)', 9: 'Make macro temporary', 10: 'Make macro permanent' } }],

  // Status readback (IG chapter 19)
  ['*sT', 'Set Status Readback Location Type', 'status', 'IG 19-4'],
  ['*sU', 'Set Status Readback Location Unit', 'status', 'IG 19-4'],
  ['*sI', 'Inquire Status Readback Entity', 'status', 'IG 19-5'],
  ['*sM', 'Free Memory Space', 'status', 'IG 19-10'],
  ['&rF', 'Flush All Pages', 'status', 'IG 19-11'],
  ['*sX', 'Echo', 'status', 'IG 19-12'],
  ['&nW', 'Alphanumeric ID', 'misc', 'IG A-2', { dataKind: 'alphaId' }],
  // these two end in W but no data follows (IG 4-6)
  ['&kW', 'Device Specific Control', 'misc', 'IG 4-6'],
  ['&dW', 'Underline (device specific)', 'misc', 'IG 4-6'],
  ['&cW', 'Cluster Printing', 'misc', 'IG A-6', { dataKind: 'binary' }],

  // Obsolete codes (IG chapter 20): recognized and ignored
  ['&aT', 'Set Horizontal Tab', 'obsolete', 'IG 20-3'],
  ['&aU', 'Clear Horizontal Tab', 'obsolete', 'IG 20-3'],
  ['1', 'Set Horizontal Tab at Current Column', 'obsolete', 'IG 20-3'],
  ['2', 'Clear Horizontal Tab at Current Column', 'obsolete', 'IG 20-3'],
  ['3', 'Clear All Horizontal Tabs', 'obsolete', 'IG 20-3'],
  ['I', 'Horizontal Tabulation', 'obsolete', 'IG 20-3'],
  ['&lR', 'Clear Vertical Tab', 'obsolete', 'IG 20-4'],
  ['&lY', 'Set Vertical Tab', 'obsolete', 'IG 20-4'],
  ['&lV', 'Print with Paper Motion via VFC', 'obsolete', 'IG 20-5'],
  ['&lW', 'Define VFC Table', 'obsolete', 'IG 20-5', { dataKind: 'binary' }],
  ['*rL', 'Horizontal Raster Resolution', 'obsolete', 'IG 20-8'],
  ['*rV', 'Vertical Raster Resolution', 'obsolete', 'IG 20-8'],
  ['*tG', 'GPIS Data Binding', 'obsolete', 'IG 20-8'],
  ['*tM', 'Vector Graphics Operating Mode', 'obsolete', 'IG 20-9'],
  ['*tN', 'Vector Graphics Mapping Mode', 'obsolete', 'IG 20-9'],
  ['*tP', 'Print Control', 'obsolete', 'IG 20-9'],
  ['*pN', 'Print Mode', 'obsolete', 'IG 20-9'],
  ['*rQ', 'Raster Graphics Quality', 'obsolete', 'IG 20-10'],
  ['*tW', 'GPIS Data Transfer', 'obsolete', 'IG 20-11', { dataKind: 'binary' }],
  ['*zC', 'Bar Code Label Placement', 'obsolete', 'IG 20-11'],
  ['*zH', 'Bar Code Label Height', 'obsolete', 'IG 20-11'],
  ['*zQ', 'Bar Code Header Control', 'obsolete', 'IG 20-12'],
  ['*zX', 'Bar Code Label X Offset', 'obsolete', 'IG 20-12'],
  ['*zR', 'Bar Code Wide Bar Width', 'obsolete', 'IG 20-13'],
  ['*zS', 'Bar Code Narrow Bar Width', 'obsolete', 'IG 20-13'],
  ['*zT', 'Bar Code Wide Space Width', 'obsolete', 'IG 20-13'],
  ['*zU', 'Bar Code Narrow Space Width', 'obsolete', 'IG 20-13'],
  ['*zV', 'Bar Code Selection', 'obsolete', 'IG 20-13'],
  ['&vS', 'Text Color', 'obsolete', 'IG 20-14'],
  ['*cC', 'Large Character Placement', 'obsolete', 'IG 20-22'],
  ['*cM', 'Large Character Size', 'obsolete', 'IG 20-22'],
  ['*cN', 'Large Character Tab', 'obsolete', 'IG 20-22'],
  ['&kI', 'Character Set Selection Control', 'obsolete', 'IG 20-23'],
  ['&sI', 'Character Set Default Control', 'obsolete', 'IG 20-24'],
  ['&lJ', 'Auto Centering and Justification', 'obsolete', 'IG 20-24'],
  ['&kE', 'Print Enhancement (Underline)', 'obsolete', 'IG 20-25'],
  ['&kF', 'Shift-In/Shift-Out Control', 'obsolete', 'IG 20-25'],
  ['?', 'I/O Status Request', 'obsolete', 'IG 20-26'],
  ['4', 'Set Left Margin at Current Position', 'obsolete', 'IG 20-26'],
  ['5', 'Set Right Margin at Current Position', 'obsolete', 'IG 20-26'],
  ['^', 'Primary Status Request', 'obsolete', 'IG 20-27'],
  ['n', 'Transfer to On-Line State', 'obsolete', 'IG 20-27'],
  ['o', 'Transfer to Off-Line State', 'obsolete', 'IG 20-27'],
  ['*rK', 'Return Model Number', 'obsolete', 'IG 20-27'],
  ['*s^', 'Return Model Number', 'obsolete', 'IG 20-27'],
  ['*tF', 'QMS Magnum-V Enable/Disable', 'obsolete', 'IG 20-27'],
  ['&kV', 'Head View Enable/Disable', 'obsolete', 'IG 20-28'],

  // Anything else
  ['UNKNOWN', 'Unknown or malformed bytes', 'unknown', 'IG 4-1'],
];

/**
 * Builds the readable form of a key.
 * @param {string} key Registry key.
 * @returns {string} E.g. "Esc&l#A", "Esc E", "<FF>".
 */
function readable(key) {
  if (key.startsWith('<') || key === 'TEXT' || key === 'HPGL' || key === 'UNKNOWN') return key;
  if (key === '%X') return 'Esc%-12345X';
  if (key.endsWith('ID')) return `Esc${key[0]}<symbol set>`;
  if (key.length === 1) return `Esc${key}`;
  return `Esc${key.slice(0, -1)}#${key.slice(-1)}`;
}

/** All registry entries, indexed by id. @type {RegistryEntry[]} */
export const REGISTRY = TABLE.map(([key, name, group, spec, opts = {}], id) => ({
  id,
  key,
  sequence: readable(key),
  name,
  group: opts.group ?? group,
  dataKind: opts.dataKind ?? null,
  absLength: opts.absLength,
  spec,
  values: opts.values,
  unit: opts.unit,
  source: opts.source ?? 'reference',
}));

/** Registry entries by key. @type {Map<string, RegistryEntry>} */
export const BY_KEY = new Map(REGISTRY.map((e) => [e.key, e]));

/** Ids of frequently used pseudo entries. */
export const IDS = Object.freeze({
  TEXT: BY_KEY.get('TEXT').id,
  HPGL: BY_KEY.get('HPGL').id,
  UNKNOWN: BY_KEY.get('UNKNOWN').id,
  UEL: BY_KEY.get('%X').id,
});

/** Control code byte → registry key. */
export const CONTROL_KEYS = Object.freeze({
  0: '<NUL>', 7: '<BEL>', 8: '<BS>', 9: '<HT>', 10: '<LF>', 11: '<VT>', 12: '<FF>', 13: '<CR>', 14: '<SO>', 15: '<SI>',
});

/**
 * Finds the registry entry of a parameterized sequence part.
 * @param {string} param Parameterized character, e.g. "&".
 * @param {string} group Group character or "".
 * @param {string} terminator Upper-case parameter character.
 * @returns {RegistryEntry|undefined} Entry, or undefined for unknown sequences.
 */
export function lookupParam(param, group, terminator) {
  const key = param + group + terminator;
  const entry = BY_KEY.get(key);
  if (entry) return entry;
  // Esc(<value><letter> and Esc)<value><letter> select a symbol set (IG 9-8)
  if ((param === '(' || param === ')') && group === '' && terminator !== 'X' && terminator !== '@') {
    return BY_KEY.get(`${param}ID`);
  }
  return undefined;
}

/**
 * Finds the registry entry of a two-character sequence (Esc + one character).
 * @param {string} char The character after Esc.
 * @returns {RegistryEntry|undefined} Entry, or undefined.
 */
export function lookupTwoChar(char) {
  return BY_KEY.get(char);
}
