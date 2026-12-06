/**
 * PCL XL registry: the tags of the binary stream (data types, attribute IDs, operators), the
 * enumerated attribute values and the error names of the PCL XL references, each with the
 * section it comes from (constitution Principle I).
 *
 * References (research.md): XL20 = PCL XL Feature Reference Protocol Class 2.0 (rev p2.2),
 * XL21 = Class 2.1 Supplement, XL30 = Class 3.0 Supplement.
 *
 * A PCL XL stream is a sequence of tags. An operator is preceded by its attribute list; each
 * attribute is a typed value followed by an attribute ID (XL20 §2, App. D):
 *   `c1 4b 00  f8 89  c1 ...  41` = uint16 75, attribute 137 (UnitsPerMeasure) …, BeginSession.
 */

// ---------------------------------------------------------------- data types (XL20 App. D)

/**
 * @typedef {object} DataType
 * @property {number} tag Tag byte.
 * @property {string} name Name as in the reference (e.g. 'uint16_xy').
 * @property {'ubyte'|'uint16'|'uint32'|'sint16'|'sint32'|'real32'} elem Element type.
 * @property {number} size Bytes per element.
 * @property {'scalar'|'array'|'xy'|'box'} shape Number of elements: 1, a counted array, 2 or 4.
 * @property {string} spec Reference.
 */

const ELEM_SIZE = { ubyte: 1, uint16: 2, uint32: 4, sint16: 2, sint32: 4, real32: 4 };

/** Data type tags by tag byte (XL20 App. D; XL30 App. B lists the same values). */
export const DATA_TYPES = new Map();
for (const [base, shape] of [[0xc0, 'scalar'], [0xc8, 'array'], [0xd0, 'xy'], [0xe0, 'box']]) {
  ['ubyte', 'uint16', 'uint32', 'sint16', 'sint32', 'real32'].forEach((elem, k) => {
    const tag = base + k;
    const name = shape === 'scalar' ? elem : `${elem}_${shape}`;
    DATA_TYPES.set(tag, { tag, name, elem, size: ELEM_SIZE[elem], shape, spec: 'XL20 App. D' });
  });
}

/** Attribute ID tag with a one-byte ID (XL20 App. D). */
export const ATTR_UBYTE = 0xf8;
/** Attribute ID tag with a two-byte ID (XL20 App. D). */
export const ATTR_UINT16 = 0xf9;
/** Embedded data with a four-byte length (XL20 App. D, §2.8). */
export const DATA_LENGTH = 0xfa;
/** Embedded data with a one-byte length (XL20 App. D, §2.8). */
export const DATA_LENGTH_BYTE = 0xfb;

/**
 * True for white space bytes between tags (XL20 App. D: 0x00, 0x09–0x0D, 0x20).
 * @param {number} b Byte.
 * @returns {boolean} Result.
 */
export function isWhiteSpace(b) {
  return b === 0x00 || b === 0x20 || (b >= 0x09 && b <= 0x0d);
}

// ---------------------------------------------------------------- attributes (XL20 App. E, F)

/**
 * @typedef {object} AttributeDef
 * @property {number} id Attribute ID.
 * @property {string} name Name.
 * @property {string[]} types Accepted data type names (App. F).
 * @property {string} [enumName] Name of its enumeration (App. G).
 * @property {string} cls Protocol class that introduced it.
 * @property {string} spec Reference.
 */

/** [id, name, types, enumeration, class, spec] */
const ATTRS = [
  [2, 'PaletteDepth', 'ubyte', 'ColorDepth', '1.1', 'XL20 App. E, F'],
  [3, 'ColorSpace', 'ubyte', 'ColorSpace', '1.1', 'XL20 App. E, F'],
  [4, 'NullBrush', 'ubyte', null, '1.1', 'XL20 App. E, F'],
  [5, 'NullPen', 'ubyte', null, '1.1', 'XL20 App. E, F'],
  [6, 'PaletteData', 'ubyte_array', null, '1.1', 'XL20 App. E, F'],
  [8, 'PatternSelectID', 'sint16', null, '1.1', 'XL20 App. E, F'],
  [9, 'GrayLevel', 'ubyte real32', null, '1.1', 'XL20 App. E, F'],
  [11, 'RGBColor', 'ubyte_array real32_array', null, '1.1', 'XL20 App. E, F'],
  [12, 'PatternOrigin', 'sint16_xy', null, '1.1', 'XL20 App. E, F'],
  [13, 'NewDestinationSize', 'uint16_xy', null, '1.1', 'XL20 App. E, F'],
  [14, 'PrimaryArray', 'ubyte_array real32_array', null, '2.0', 'XL20 App. E, F'],
  [15, 'PrimaryDepth', 'ubyte', 'ColorDepth', '2.0', 'XL20 App. E, F'],
  [29, 'AllObjectTypes', 'ubyte', null, '3.0', 'XL30 App. E, F'],
  [30, 'TextObjects', 'ubyte', null, '3.0', 'XL30 App. E, F'],
  [31, 'VectorObjects', 'ubyte', null, '3.0', 'XL30 App. E, F'],
  [32, 'RasterObjects', 'ubyte', null, '3.0', 'XL30 App. E, F'],
  [33, 'DeviceMatrix', 'ubyte', 'DitherMatrix', '1.1', 'XL20 App. E, F'],
  [34, 'DitherMatrixDataType', 'ubyte', 'DataType', '1.1', 'XL20 App. E, F'],
  [35, 'DitherOrigin', 'ubyte_xy uint16_xy sint16_xy', null, '1.1', 'XL20 App. E, F'],
  [36, 'MediaDestination', 'ubyte ubyte_array uint16_array', 'MediaDestination', '2.0', 'XL20 App. E, F'],
  [37, 'MediaSize', 'ubyte ubyte_array uint16_array', 'MediaSize', '1.1', 'XL20 App. E, F'],
  [38, 'MediaSource', 'ubyte', 'MediaSource', '1.1', 'XL20 App. E, F'],
  [39, 'MediaType', 'ubyte_array uint16_array', null, '1.1', 'XL20 App. E, F'],
  [40, 'Orientation', 'ubyte', 'Orientation', '1.1', 'XL20 App. E, F'],
  [41, 'PageAngle', 'uint16 sint16 real32', null, '1.1', 'XL20 App. E, F'],
  [42, 'PageOrigin', 'ubyte_xy uint16_xy sint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [43, 'PageScale', 'ubyte_xy uint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [44, 'ROP3', 'ubyte', null, '1.1', 'XL20 App. E, F'],
  [45, 'TxMode', 'ubyte', 'TxMode', '1.1', 'XL20 App. E, F'],
  [47, 'CustomMediaSize', 'uint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [48, 'CustomMediaSizeUnits', 'ubyte', 'Measure', '1.1', 'XL20 App. E, F'],
  [49, 'PageCopies', 'uint16', null, '1.1', 'XL20 App. E, F'],
  [50, 'DitherMatrixSize', 'uint16_xy', null, '1.1', 'XL20 App. E, F'],
  [51, 'DitherMatrixDepth', 'ubyte', 'ColorDepth', '1.1', 'XL20 App. E, F'],
  [52, 'SimplexPageMode', 'ubyte', 'SimplexPageMode', '1.1', 'XL20 App. E, F'],
  [53, 'DuplexPageMode', 'ubyte', 'DuplexPageMode', '1.1', 'XL20 App. E, F'],
  [54, 'DuplexPageSide', 'ubyte', 'DuplexPageSide', '1.1', 'XL20 App. E, F'],
  [65, 'ArcDirection', 'ubyte', 'ArcDirection', '1.1', 'XL20 App. E, F'],
  [66, 'BoundingBox', 'ubyte_box uint16_box sint16_box real32_box', null, '1.1', 'XL20 App. E, F'],
  [67, 'DashOffset', 'ubyte uint16 sint16 real32', null, '1.1', 'XL20 App. E, F'],
  [68, 'EllipseDimension', 'ubyte_xy uint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [69, 'EndPoint', 'ubyte_xy uint16_xy sint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [70, 'FillMode', 'ubyte', 'FillMode', '1.1', 'XL20 App. E, F'],
  [71, 'LineCapStyle', 'ubyte', 'LineCap', '1.1', 'XL20 App. E, F'],
  [72, 'LineJoinStyle', 'ubyte', 'LineJoin', '1.1', 'XL20 App. E, F'],
  [73, 'MiterLength', 'ubyte uint16 real32', null, '1.1', 'XL20 App. E, F'],
  [74, 'LineDashStyle', 'ubyte_array uint16_array sint16_array real32_array', null, '1.1', 'XL20 App. E, F'],
  [75, 'PenWidth', 'ubyte uint16 real32', null, '1.1', 'XL20 App. E, F'],
  [76, 'Point', 'ubyte_xy uint16_xy sint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [77, 'NumberOfPoints', 'ubyte uint16', null, '1.1', 'XL20 App. E, F'],
  [78, 'SolidLine', 'ubyte', null, '1.1', 'XL20 App. E, F'],
  [79, 'StartPoint', 'ubyte_xy uint16_xy sint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [80, 'PointType', 'ubyte', 'DataType', '1.1', 'XL20 App. E, F'],
  [81, 'ControlPoint1', 'ubyte_xy uint16_xy sint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [82, 'ControlPoint2', 'ubyte_xy uint16_xy sint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [83, 'ClipRegion', 'ubyte', 'ClipRegion', '1.1', 'XL20 App. E, F'],
  [84, 'ClipMode', 'ubyte', 'FillMode', '1.1', 'XL20 App. E, F'],
  [98, 'ColorDepth', 'ubyte', 'ColorDepth', '1.1', 'XL20 App. E, F'],
  [99, 'BlockHeight', 'uint16', null, '1.1', 'XL20 App. E, F'],
  [100, 'ColorMapping', 'ubyte', 'ColorMapping', '1.1', 'XL20 App. E, F'],
  [101, 'CompressMode', 'ubyte', 'CompressMode', '1.1', 'XL20 App. E, F; XL21 App. G'],
  [102, 'DestinationBox', 'uint16_box', null, '1.1', 'XL20 App. E, F'],
  [103, 'DestinationSize', 'uint16_xy', null, '1.1', 'XL20 App. E, F'],
  [104, 'PatternPersistence', 'ubyte', 'PatternPersistence', '1.1', 'XL20 App. E, F'],
  [105, 'PatternDefineID', 'sint16', null, '1.1', 'XL20 App. E, F'],
  [107, 'SourceHeight', 'uint16', null, '1.1', 'XL20 App. E, F'],
  [108, 'SourceWidth', 'uint16', null, '1.1', 'XL20 App. E, F'],
  [109, 'StartLine', 'uint16', null, '1.1', 'XL20 App. E, F'],
  [110, 'PadBytesMultiple', 'ubyte', null, '2.0', 'XL20 App. E, F'],
  [111, 'BlockByteLength', 'uint32', null, '2.0', 'XL20 App. E, F'],
  [115, 'NumberOfScanLines', 'uint16', null, '1.1', 'XL20 App. E, F'],
  [120, 'ColorTreatment', 'ubyte', 'ColorTreatment', '2.1', 'XL21 App. E, F'],
  [129, 'CommentData', 'ubyte_array uint16_array', null, '1.1', 'XL20 App. E, F'],
  [130, 'DataOrg', 'ubyte', 'DataOrg', '1.1', 'XL20 App. E, F'],
  [134, 'Measure', 'ubyte', 'Measure', '1.1', 'XL20 App. E, F'],
  [136, 'SourceType', 'ubyte', 'DataSource', '1.1', 'XL20 App. E, F'],
  [137, 'UnitsPerMeasure', 'uint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [139, 'StreamName', 'ubyte_array uint16_array', null, '1.1', 'XL20 App. E, F'],
  [140, 'StreamDataLength', 'uint32', null, '1.1', 'XL20 App. E, F'],
  [143, 'ErrorReport', 'ubyte', 'ErrorReport', '1.1', 'XL20 App. E, F'],
  [161, 'CharAngle', 'uint16 sint16 real32', null, '1.1', 'XL20 App. E, F'],
  [162, 'CharCode', 'ubyte uint16', null, '1.1', 'XL20 App. E, F'],
  [163, 'CharDataSize', 'uint16 uint32', null, '1.1', 'XL20 App. E, F'],
  [164, 'CharScale', 'ubyte_xy uint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [165, 'CharShear', 'ubyte_xy uint16_xy sint16_xy real32_xy', null, '1.1', 'XL20 App. E, F'],
  [166, 'CharSize', 'ubyte uint16 real32', null, '1.1', 'XL20 App. E, F'],
  [167, 'FontHeaderLength', 'uint16', null, '1.1', 'XL20 App. E, F'],
  [168, 'FontName', 'ubyte_array uint16_array', null, '1.1', 'XL20 App. E, F'],
  [169, 'FontFormat', 'ubyte', null, '1.1', 'XL20 App. E, F'],
  [170, 'SymbolSet', 'uint16', null, '1.1', 'XL20 App. E, F'],
  [171, 'TextData', 'ubyte_array uint16_array', null, '1.1', 'XL20 App. E, F'],
  [172, 'CharSubModeArray', 'ubyte_array', 'CharSubModeArray', '1.1', 'XL20 App. E, F'],
  // XL30 App. E names 173 PCLSelectFont (SetFont); XL30 App. F also lists WritingMode (2.0,
  // SetCharAttributes) with the same number. The operator decides the name (see attributeName).
  [173, 'PCLSelectFont', 'ubyte_array', null, '3.0', 'XL30 App. E, F'],
  [175, 'XSpacingData', 'ubyte_array uint16_array sint16_array', null, '1.1', 'XL20 App. E, F'],
  [176, 'YSpacingData', 'ubyte_array uint16_array sint16_array', null, '1.1', 'XL20 App. E, F'],
  [177, 'CharBoldValue', 'real32', null, '1.1', 'XL20 App. E, F'],
];

/** @type {Map<number, AttributeDef>} Attributes by ID. */
export const ATTRIBUTES = new Map(ATTRS.map(([id, name, types, enumName, cls, spec]) => [id, {
  id, name, types: types.split(' '), enumName: enumName ?? undefined, cls, spec,
}]));
/** @type {Map<string, number>} Attribute IDs by name. */
export const ATTR = new Map(ATTRS.map(([id, name]) => [name, id]));
ATTR.set('WritingMode', 173);

/** The WritingMode attribute of SetCharAttributes (XL30 App. F, class 2.0). */
const WRITING_MODE = { id: 173, name: 'WritingMode', types: ['ubyte'], enumName: 'WritingMode', cls: '2.0', spec: 'XL30 App. F' };

/**
 * Definition of an attribute as used by an operator (173 is WritingMode for SetCharAttributes).
 * @param {number} id Attribute ID.
 * @param {number} [opTag] Operator tag.
 * @returns {AttributeDef|undefined} Definition.
 */
export function attributeDef(id, opTag) {
  if (id === 173 && opTag === 0x56) return WRITING_MODE;
  return ATTRIBUTES.get(id);
}

// ---------------------------------------------------------------- enumerations (XL20/XL30 App. G)

/** Enumerated values by enumeration name: value → name (App. G). */
export const ENUMS = {
  ArcDirection: ['eClockWise', 'eCounterClockWise'],
  CharSubModeArray: ['eNoSubstitution', 'eVerticalSubstitution'],
  ClipRegion: ['eInterior', 'eExterior'],
  ColorDepth: ['e1Bit', 'e4Bit', 'e8Bit'],
  ColorMapping: ['eDirectPixel', 'eIndexedPixel'],
  ColorSpace: [undefined, 'eGray', 'eRGB'],
  ColorTreatment: ['eNoTreatment', 'eScreenMatch', 'eVivid'],
  CompressMode: ['eNoCompression', 'eRLECompression', 'eJPEGCompression', 'eDeltaRowCompression'],
  DataOrg: ['eBinaryHighByteFirst', 'eBinaryLowByteFirst'],
  DataSource: ['eDefault'],
  DataType: ['eUByte', 'eSByte', 'eUint16', 'eSint16'],
  DitherMatrix: ['eDeviceBest'],
  DuplexPageMode: ['eDuplexHorizontalBinding', 'eDuplexVerticalBinding'],
  DuplexPageSide: ['eFrontMediaSide', 'eBackMediaSide'],
  ErrorReport: ['eNoReporting', 'eBackChannel', 'eErrorPage', 'eBackChAndErrPage', 'eNWBackChannel', 'eNWErrorPage', 'eNWBackChAndErrPage'],
  FillMode: ['eNonZeroWinding', 'eEvenOdd'],
  LineCap: ['eButtCap', 'eRoundCap', 'eSquareCap', 'eTriangleCap'],
  LineJoin: ['eMiterJoin', 'eRoundJoin', 'eBevelJoin', 'eNoJoin'],
  Measure: ['eInch', 'eMillimeter', 'eTenthsOfAMillimeter'],
  MediaDestination: ['eDefaultDestination', 'eFaceDownBin', 'eFaceUpBin', 'eJobOffsetBin'],
  MediaSize: Object.assign([
    'eLetterPaper', 'eLegalPaper', 'eA4Paper', 'eExecPaper', 'eLedgerPaper', 'eA3Paper', 'eCOM10Envelope',
    'eMonarchEnvelope', 'eC5Envelope', 'eDLEnvelope', 'eJB4Paper', 'eJB5Paper', 'eB5Envelope', 'eB5Paper',
    'eJPostcard', 'eJDoublePostcard', 'eA5Paper', 'eA6Paper', 'eJB6Paper', 'JIS8K', 'JIS16K', 'JISExec',
  ], { 96: 'eDefaultPaperSize' }),
  MediaSource: ['eDefaultSource', 'eAutoSelect', 'eManualFeed', 'eMultiPurposeTray', 'eUpperCassette', 'eLowerCassette', 'eEnvelopeTray', 'eThirdCassette'],
  Orientation: ['ePortraitOrientation', 'eLandscapeOrientation', 'eReversePortrait', 'eReverseLandscape', 'eDefaultOrientation'],
  PatternPersistence: ['eTempPattern', 'ePagePattern', 'eSessionPattern'],
  SimplexPageMode: ['eSimplexFrontSide'],
  TxMode: ['eOpaque', 'eTransparent'],
  WritingMode: ['eHorizontal', 'eVertical'],
};

/**
 * Name of an enumerated value.
 * @param {string|undefined} enumName Enumeration name.
 * @param {number} value Value.
 * @returns {string|undefined} Name, e.g. 'eA4Paper'; external trays and bins are named by number.
 */
export function enumValueName(enumName, value) {
  if (!enumName) return undefined;
  const name = ENUMS[enumName]?.[value];
  if (name) return name;
  if (enumName === 'MediaSource' && value >= 8 && value <= 255) return `eExternalTray${value - 7}`;
  if (enumName === 'MediaDestination' && value >= 5 && value <= 255) return `eExternalBin${value - 4}`;
  return undefined;
}

// ---------------------------------------------------------------- operators (XL20 App. C, XL21, XL30)

/**
 * @typedef {object} OperatorDef
 * @property {number} tag Tag byte.
 * @property {string} name Name.
 * @property {'session'|'state'|'paint'|'image'|'font'|'stream'} group Inspector group (FR-053).
 * @property {string} cls Protocol class that introduced it.
 * @property {string[]} required Required attributes.
 * @property {string[]} optional Optional attributes.
 * @property {boolean} [ignored] Recorded and reported only (print quality, status; FR-063).
 * @property {string} spec Reference.
 */

const SRC = ['RGBColor', 'GrayLevel', 'PrimaryArray', 'PrimaryDepth', 'PatternSelectID', 'PatternOrigin', 'NewDestinationSize'];
const OBJ = ['AllObjectTypes', 'TextObjects', 'VectorObjects', 'RasterObjects'];
const BLOCK = ['StartLine', 'BlockHeight', 'CompressMode'];
const BLOCK_OPT = ['PadBytesMultiple', 'BlockByteLength'];
const IMAGE = ['ColorMapping', 'ColorDepth', 'SourceWidth', 'SourceHeight'];
const POINTS = ['EndPoint', 'NumberOfPoints', 'PointType'];
const BEZIER = ['NumberOfPoints', 'PointType', 'ControlPoint1', 'ControlPoint2', 'EndPoint'];

/** [tag, name, group, class, required, optional, spec, ignored?] */
const OPS = [
  [0x41, 'BeginSession', 'session', '1.1', ['Measure', 'UnitsPerMeasure'], ['ErrorReport'], 'XL20 §5.2'],
  [0x42, 'EndSession', 'session', '1.1', [], [], 'XL20 §5.2'],
  [0x43, 'BeginPage', 'session', '1.1', [], ['Orientation', 'MediaSource', 'MediaSize', 'CustomMediaSize', 'CustomMediaSizeUnits', 'SimplexPageMode', 'DuplexPageMode', 'DuplexPageSide', 'MediaDestination', 'MediaType'], 'XL20 §5.3; XL21 §3'],
  [0x44, 'EndPage', 'session', '1.1', [], ['PageCopies'], 'XL20 §5.3'],
  [0x47, 'Comment', 'session', '1.1', [], ['CommentData'], 'XL20 §5.4'],
  [0x48, 'OpenDataSource', 'session', '1.1', ['SourceType', 'DataOrg'], [], 'XL20 §5.5'],
  [0x49, 'CloseDataSource', 'session', '1.1', [], [], 'XL20 §5.5'],
  [0x4f, 'BeginFontHeader', 'font', '1.1', ['FontName', 'FontFormat'], [], 'XL20 §5.7; App. L'],
  [0x50, 'ReadFontHeader', 'font', '1.1', ['FontHeaderLength'], [], 'XL20 §5.7; App. L'],
  [0x51, 'EndFontHeader', 'font', '1.1', [], [], 'XL20 §5.7; App. L'],
  [0x52, 'BeginChar', 'font', '1.1', ['FontName'], [], 'XL20 §5.8; App. L'],
  [0x53, 'ReadChar', 'font', '1.1', ['CharCode', 'CharDataSize'], [], 'XL20 §5.8; App. L'],
  [0x54, 'EndChar', 'font', '1.1', [], [], 'XL20 §5.8; App. L'],
  [0x55, 'RemoveFont', 'font', '1.1', ['FontName'], [], 'XL20 §5.9'],
  [0x56, 'SetCharAttributes', 'font', '2.0', ['WritingMode'], [], 'XL20 §5.10'],
  [0x57, 'SetDefaultGS', 'state', '3.0', [], [], 'XL30 App. B'],
  [0x58, 'SetColorTreatment', 'state', '2.1', [], ['ColorTreatment', ...OBJ], 'XL21 §5', true],
  [0x5b, 'BeginStream', 'stream', '2.0', ['StreamName'], [], 'XL20 §5.11; XL21 §4'],
  [0x5c, 'ReadStream', 'stream', '2.0', ['StreamDataLength'], [], 'XL20 §5.11; XL21 §4'],
  [0x5d, 'EndStream', 'stream', '2.0', [], [], 'XL20 §5.11; XL21 §4'],
  [0x5e, 'ExecStream', 'stream', '2.0', ['StreamName'], [], 'XL20 §5.11; XL21 §4'],
  [0x5f, 'RemoveStream', 'stream', '2.0', ['StreamName'], [], 'XL20 §5.11; XL21 §4'],
  [0x60, 'PopGS', 'state', '1.1', [], [], 'XL20 §6.2'],
  [0x61, 'PushGS', 'state', '1.1', [], [], 'XL20 §6.2'],
  [0x62, 'SetClipReplace', 'state', '1.1', ['ClipRegion'], [], 'XL20 §6.3'],
  [0x63, 'SetBrushSource', 'state', '1.1', [], [...SRC, 'NullBrush'], 'XL20 §6.4'],
  [0x64, 'SetCharAngle', 'font', '1.1', ['CharAngle'], [], 'XL20 §6.5'],
  [0x65, 'SetCharScale', 'font', '1.1', ['CharScale'], [], 'XL20 §6.5'],
  [0x66, 'SetCharShear', 'font', '1.1', ['CharShear'], [], 'XL20 §6.5'],
  [0x67, 'SetClipIntersect', 'state', '1.1', ['ClipRegion'], [], 'XL20 §6.3'],
  [0x68, 'SetClipRectangle', 'state', '1.1', ['ClipRegion', 'BoundingBox'], [], 'XL20 §6.3'],
  [0x69, 'SetClipToPage', 'state', '1.1', [], [], 'XL20 §6.3'],
  [0x6a, 'SetColorSpace', 'state', '1.1', [], ['ColorSpace', 'PaletteDepth', 'PaletteData'], 'XL20 §6.6'],
  [0x6b, 'SetCursor', 'state', '1.1', ['Point'], [], 'XL20 §6.7'],
  [0x6c, 'SetCursorRel', 'state', '1.1', ['Point'], [], 'XL20 §6.7'],
  [0x6d, 'SetHalftoneMethod', 'state', '1.1', [], ['DitherOrigin', 'DeviceMatrix', 'DitherMatrixDataType', 'DitherMatrixSize', 'DitherMatrixDepth', ...OBJ], 'XL20 §6.8', true],
  [0x6e, 'SetFillMode', 'state', '1.1', ['FillMode'], [], 'XL20 §6.9'],
  [0x6f, 'SetFont', 'font', '1.1', [], ['FontName', 'CharSize', 'SymbolSet', 'PCLSelectFont'], 'XL20 §6.10; XL30 §2.3'],
  [0x70, 'SetLineDash', 'state', '1.1', [], ['LineDashStyle', 'DashOffset', 'SolidLine'], 'XL20 §6.11'],
  [0x71, 'SetLineCap', 'state', '1.1', ['LineCapStyle'], [], 'XL20 §6.11'],
  [0x72, 'SetLineJoin', 'state', '1.1', ['LineJoinStyle'], [], 'XL20 §6.11'],
  [0x73, 'SetMiterLimit', 'state', '1.1', ['MiterLength'], [], 'XL20 §6.11'],
  [0x74, 'SetPageDefaultCTM', 'state', '1.1', [], [], 'XL20 §6.12'],
  [0x75, 'SetPageOrigin', 'state', '1.1', ['PageOrigin'], [], 'XL20 §6.12'],
  [0x76, 'SetPageRotation', 'state', '1.1', ['PageAngle'], [], 'XL20 §6.12'],
  [0x77, 'SetPageScale', 'state', '1.1', [], ['PageScale', 'Measure', 'UnitsPerMeasure'], 'XL20 §6.12'],
  [0x78, 'SetPatternTxMode', 'state', '1.1', ['TxMode'], [], 'XL20 §6.13'],
  [0x79, 'SetPenSource', 'state', '1.1', [], [...SRC, 'NullPen'], 'XL20 §6.4'],
  [0x7a, 'SetPenWidth', 'state', '1.1', ['PenWidth'], [], 'XL20 §6.11'],
  [0x7b, 'SetROP', 'state', '1.1', ['ROP3'], [], 'XL20 §6.13; App. M'],
  [0x7c, 'SetSourceTxMode', 'state', '1.1', ['TxMode'], [], 'XL20 §6.13'],
  [0x7d, 'SetCharBoldValue', 'font', '1.1', ['CharBoldValue'], [], 'XL20 §6.5'],
  [0x7e, 'SetNeutralAxis', 'state', '3.0', [], OBJ, 'XL30 §2', true],
  [0x7f, 'SetClipMode', 'state', '1.1', ['ClipMode'], [], 'XL20 §6.3'],
  [0x80, 'SetPathToClip', 'state', '1.1', [], [], 'XL20 §6.3'],
  [0x81, 'SetCharSubMode', 'font', '1.1', ['CharSubModeArray'], [], 'XL20 §6.5'],
  [0x82, 'BeginUserDefinedLineCaps', 'state', '3.0', [], [], 'XL30 App. B', true],
  [0x83, 'EndUserDefinedLineCaps', 'state', '3.0', [], [], 'XL30 App. B', true],
  [0x84, 'CloseSubPath', 'paint', '1.1', [], [], 'XL20 §7.2'],
  [0x85, 'NewPath', 'paint', '1.1', [], [], 'XL20 §7.2'],
  [0x86, 'PaintPath', 'paint', '1.1', [], [], 'XL20 §7.2'],
  [0x91, 'ArcPath', 'paint', '1.1', ['BoundingBox', 'StartPoint', 'EndPoint'], ['ArcDirection'], 'XL20 §7.3'],
  [0x92, 'SetColorTrapping', 'state', '3.0', [], OBJ, 'XL30 App. B', true],
  [0x93, 'BezierPath', 'paint', '1.1', [], BEZIER, 'XL20 §7.3'],
  [0x94, 'SetAdaptiveHalftoning', 'state', '3.0', [], OBJ, 'XL30 App. B', true],
  [0x95, 'BezierRelPath', 'paint', '1.1', [], BEZIER, 'XL20 §7.3'],
  [0x96, 'Chord', 'paint', '1.1', ['BoundingBox', 'StartPoint', 'EndPoint'], [], 'XL20 §7.3'],
  [0x97, 'ChordPath', 'paint', '1.1', ['BoundingBox', 'StartPoint', 'EndPoint'], [], 'XL20 §7.3'],
  [0x98, 'Ellipse', 'paint', '1.1', ['BoundingBox'], [], 'XL20 §7.3'],
  [0x99, 'EllipsePath', 'paint', '1.1', ['BoundingBox'], [], 'XL20 §7.3'],
  [0x9b, 'LinePath', 'paint', '1.1', [], POINTS, 'XL20 §7.3'],
  [0x9d, 'LineRelPath', 'paint', '1.1', [], POINTS, 'XL20 §7.3'],
  [0x9e, 'Pie', 'paint', '1.1', ['BoundingBox', 'StartPoint', 'EndPoint'], [], 'XL20 §7.3'],
  [0x9f, 'PiePath', 'paint', '1.1', ['BoundingBox', 'StartPoint', 'EndPoint'], [], 'XL20 §7.3'],
  [0xa0, 'Rectangle', 'paint', '1.1', ['BoundingBox'], [], 'XL20 §7.3'],
  [0xa1, 'RectanglePath', 'paint', '1.1', ['BoundingBox'], [], 'XL20 §7.3'],
  [0xa2, 'RoundRectangle', 'paint', '1.1', ['BoundingBox', 'EllipseDimension'], [], 'XL20 §7.3'],
  [0xa3, 'RoundRectanglePath', 'paint', '1.1', ['BoundingBox', 'EllipseDimension'], [], 'XL20 §7.3'],
  [0xa8, 'Text', 'font', '1.1', ['TextData'], ['XSpacingData', 'YSpacingData'], 'XL20 §7.4'],
  [0xa9, 'TextPath', 'font', '1.1', ['TextData'], ['XSpacingData', 'YSpacingData'], 'XL20 §7.4'],
  [0xb0, 'BeginImage', 'image', '1.1', IMAGE, ['DestinationSize', 'DestinationBox'], 'XL20 §7.5; XL21 §3'],
  [0xb1, 'ReadImage', 'image', '1.1', BLOCK, BLOCK_OPT, 'XL20 §7.5; XL21 §3'],
  [0xb2, 'EndImage', 'image', '1.1', [], [], 'XL20 §7.5'],
  [0xb3, 'BeginRastPattern', 'image', '1.1', [...IMAGE, 'PatternDefineID', 'PatternPersistence'], ['DestinationSize'], 'XL20 §7.6; XL21 §3'],
  [0xb4, 'ReadRastPattern', 'image', '1.1', BLOCK, BLOCK_OPT, 'XL20 §7.6; XL21 §3'],
  [0xb5, 'EndRastPattern', 'image', '1.1', [], [], 'XL20 §7.6'],
  [0xb6, 'BeginScan', 'image', '1.1', [], [], 'XL20 §7.7'],
  [0xb8, 'EndScan', 'image', '1.1', [], [], 'XL20 §7.7'],
  [0xb9, 'ScanLineRel', 'image', '1.1', [], ['NumberOfScanLines'], 'XL20 §7.7'],
  [0xbf, 'PassThrough', 'stream', '3.0', [], [], 'XL30 §2.2'],
];

/** @type {Map<number, OperatorDef>} Operators by tag. */
export const OPERATORS = new Map(OPS.map(([tag, name, group, cls, required, optional, spec, ignored]) => [tag, {
  tag, name, group, cls, required, optional, spec, ignored: ignored === true,
}]));
/** @type {Map<string, number>} Operator tags by name. */
export const OP = new Map(OPS.map(([tag, name]) => [name, tag]));

/**
 * Base of the command index `registryId` of PCL XL rows: XL_ID_BASE + operator tag (xlop, and
 * xldata with its operator's tag), XL_ID_BASE for the stream header. Far above the PCL 5
 * registry ids, so the two never collide.
 */
export const XL_ID_BASE = 0xf000;

/** Inspector groups of PCL XL rows (FR-053). */
export const XL_GROUPS = Object.freeze(['session', 'state', 'paint', 'image', 'font', 'stream', 'unknown']);

/**
 * True if a byte is in the operator tag range (XL20 App. D: 0x41–0xBF). Tags in that range that
 * are not in OPERATORS are reserved or vendor-unique operators.
 * @param {number} b Byte.
 * @returns {boolean} Result.
 */
export function isOperatorTag(b) {
  return b >= 0x41 && b <= 0xbf;
}

// ---------------------------------------------------------------- errors (XL20 App. K)

/** Error and warning names of App. K used in diagnostics, with their meaning. */
export const XL_ERRORS = Object.freeze({
  IllegalOperatorSequence: 'An operator came out of the legal order of operators',
  IllegalTag: 'A byte is not a defined data type, attribute or operator tag',
  IllegalAttribute: 'An attribute is not valid for this operator',
  IllegalAttributeCombination: 'Attributes of this operator conflict',
  IllegalAttributeDataType: 'The data type of an attribute value is not valid for that attribute',
  IllegalAttributeValue: 'An attribute value is out of range',
  MissingAttribute: 'A required attribute is missing',
  IllegalArraySize: 'An array has an invalid number of elements',
  MissingData: 'Embedded data is shorter than declared',
  ColorSpaceMismatch: 'The color does not match the current color space',
  RasterPatternUndefined: 'PatternSelectID does not identify a raster pattern',
  ClipModeMismatch: 'An exterior clip region requires the even-odd clip mode',
  FontUndefinedNoSubstituteFound: 'The font is not defined and no substitute was found',
  SymbolSetRemapUndefined: 'The font cannot be used with the requested symbol set',
  StreamUndefined: 'The stream to execute is not defined',
  StreamNestingFull: 'Streams are nested too deeply or call themselves',
  UnsupportedBinding: 'The stream header asks for a binding PCL XL does not support',
  UnsupportedClassName: 'The class name of the stream header is unknown',
  UnsupportedProtocol: 'The protocol class or revision is unsupported',
  IllegalStreamHeader: 'The stream header is in an unrecognized format',
  UndefinedFontNotRemoved: 'An attempt was made to remove an undefined font',
  UndefinedStreamNotRemoved: 'An attempt was made to remove an undefined stream',
});

/** Reference of the error names. */
export const XL_ERRORS_SPEC = 'XL20 App. K';
