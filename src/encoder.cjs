const crypto = require('crypto');
const dxt = require('dxt-js');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { PNG } = require('pngjs');
const { topLevelSize } = require('./decryption.cjs');

const TGA_SIGNATURE = 'TRUEVISION-XFILE.';
const NTF_SIGNATURE = Buffer.from('NTF');
const NTF_VERSION_PLAIN = 3;

const QUALITY_FLAGS = {
  fast: dxt.flags.ColourRangeFit,
  normal: dxt.flags.ColourClusterFit,
  high: dxt.flags.ColourIterativeClusterFit
};

const QUALITY_LEVELS = Object.keys(QUALITY_FLAGS);
const DEFAULT_QUALITY = 'fast';

const FORMAT_ORDER = [
  'dxt1',
  'dxt3',
  'dxt5',
  'a1r5g5b5',
  'a4r4g4b4',
  'x8r8g8b8',
  'a8r8g8b8'
];

const FORMAT_TO_D3D = {
  dxt1: 0x31545844, // 'DXT1'
  dxt2: 0x32545844, // 'DXT2' (premultiplied alpha BC2, preserved only when original is DXT2)
  dxt3: 0x33545844, // 'DXT3'
  dxt4: 0x34545844, // 'DXT4' (premultiplied alpha BC3, preserved only when original is DXT4)
  dxt5: 0x35545844, // 'DXT5'
  a8r8g8b8: 21,
  x8r8g8b8: 22,
  a1r5g5b5: 25,
  a4r4g4b4: 26
};

const D3D_TO_FORMAT = {
  0x31545844: 'dxt1',
  0x32545844: 'dxt2',
  0x33545844: 'dxt3',
  0x34545844: 'dxt4',
  0x35545844: 'dxt5',
  21: 'a8r8g8b8',
  22: 'x8r8g8b8',
  25: 'a1r5g5b5',
  26: 'a4r4g4b4'
};

// Premultiplied-alpha formats are intentionally excluded from FORMAT_ORDER
// (--min-format / --max-format), but map to their straight-alpha tier when comparing bounds.
const SPECIAL_FORMAT_RANK = {
  dxt2: FORMAT_ORDER.indexOf('dxt3'),
  dxt4: FORMAT_ORDER.indexOf('dxt5')
};

function getFormatRank(format) {
  const rank = FORMAT_ORDER.indexOf(format);
  if (rank !== -1) return rank;
  return Object.prototype.hasOwnProperty.call(SPECIAL_FORMAT_RANK, format)
    ? SPECIAL_FORMAT_RANK[format]
    : -1;
}

function isCompressedFormat(format) {
  return format === 'dxt1' || format === 'dxt2' || format === 'dxt3' || format === 'dxt4' || format === 'dxt5';
}

function normalizeQuality(quality) {
  if (quality === undefined || quality === null || quality === '') {
    return DEFAULT_QUALITY;
  }
  const lower = String(quality).toLowerCase().trim();
  if (!Object.prototype.hasOwnProperty.call(QUALITY_FLAGS, lower)) {
    throw new Error(`Invalid quality "${quality}". Supported qualities: ${QUALITY_LEVELS.join(', ')}`);
  }
  return lower;
}

function normalizeFormatName(format) {
  if (!format) return null;
  const lower = String(format).toLowerCase().trim();
  if (!FORMAT_ORDER.includes(lower)) {
    throw new Error(`Invalid format "${format}". Supported formats: ${FORMAT_ORDER.join(', ')}`);
  }
  return lower;
}

function validateFormatBounds(minFormat, maxFormat) {
  const normalizedMin = normalizeFormatName(minFormat);
  const normalizedMax = normalizeFormatName(maxFormat);

  if (normalizedMin && normalizedMax) {
    const minRank = FORMAT_ORDER.indexOf(normalizedMin);
    const maxRank = FORMAT_ORDER.indexOf(normalizedMax);
    if (minRank > maxRank) {
      throw new Error(`--min-format (${normalizedMin}) cannot be higher than --max-format (${normalizedMax}). Order: ${FORMAT_ORDER.join(' < ')}`);
    }
  }

  return { minFormat: normalizedMin, maxFormat: normalizedMax };
}

function resolveTargetFormat(originalFormat, minFormat, maxFormat) {
  const bounds = validateFormatBounds(minFormat, maxFormat);
  let target = originalFormat;
  let targetRank = getFormatRank(target);

  if (bounds.minFormat) {
    const minRank = FORMAT_ORDER.indexOf(bounds.minFormat);
    if (targetRank === -1 || targetRank < minRank) {
      target = bounds.minFormat;
      targetRank = minRank;
    }
  }

  if (bounds.maxFormat) {
    const maxRank = FORMAT_ORDER.indexOf(bounds.maxFormat);
    if (targetRank === -1 || targetRank > maxRank) {
      target = bounds.maxFormat;
      targetRank = maxRank;
    }
  }

  return target;
}

function downsampleRgba2x(rgba, width, height) {
  const nextWidth = Math.max(1, width >> 1);
  const nextHeight = Math.max(1, height >> 1);
  const out = Buffer.allocUnsafe(nextWidth * nextHeight * 4);

  for (let y = 0; y < nextHeight; y++) {
    const sy0 = Math.min(height - 1, y * 2);
    const sy1 = Math.min(height - 1, sy0 + 1);

    for (let x = 0; x < nextWidth; x++) {
      const sx0 = Math.min(width - 1, x * 2);
      const sx1 = Math.min(width - 1, sx0 + 1);

      const i00 = (sy0 * width + sx0) * 4;
      const i10 = (sy0 * width + sx1) * 4;
      const i01 = (sy1 * width + sx0) * 4;
      const i11 = (sy1 * width + sx1) * 4;
      const dst = (y * nextWidth + x) * 4;

      out[dst] = (rgba[i00] + rgba[i10] + rgba[i01] + rgba[i11] + 2) >> 2;
      out[dst + 1] = (rgba[i00 + 1] + rgba[i10 + 1] + rgba[i01 + 1] + rgba[i11 + 1] + 2) >> 2;
      out[dst + 2] = (rgba[i00 + 2] + rgba[i10 + 2] + rgba[i01 + 2] + rgba[i11 + 2] + 2) >> 2;
      out[dst + 3] = (rgba[i00 + 3] + rgba[i10 + 3] + rgba[i01 + 3] + rgba[i11 + 3] + 2) >> 2;
    }
  }

  return { width: nextWidth, height: nextHeight, data: out };
}

function generateMipChain(rgba, width, height) {
  const levels = [{ width, height, data: rgba }];
  let cur = levels[0];

  while (cur.width >= 8 && cur.height >= 8) {
    cur = downsampleRgba2x(cur.data, cur.width, cur.height);
    levels.push(cur);
  }

  return levels;
}

function premultiplyAlpha(rgba) {
  const out = Buffer.allocUnsafe(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 255) {
      out[i] = rgba[i];
      out[i + 1] = rgba[i + 1];
      out[i + 2] = rgba[i + 2];
    } else if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
    } else {
      out[i] = Math.round((rgba[i] * a) / 255);
      out[i + 1] = Math.round((rgba[i + 1] * a) / 255);
      out[i + 2] = Math.round((rgba[i + 2] * a) / 255);
    }
    out[i + 3] = a;
  }
  return out;
}

function encodeSurface(rgba, width, height, format, quality = DEFAULT_QUALITY) {
  const qualityFlag = QUALITY_FLAGS[normalizeQuality(quality)];

  switch (format) {
    case 'dxt1':
      return Buffer.from(dxt.compress(rgba, width, height, dxt.flags.DXT1 | qualityFlag));

    case 'dxt2':
      return Buffer.from(dxt.compress(premultiplyAlpha(rgba), width, height, dxt.flags.DXT3 | qualityFlag));

    case 'dxt3':
      return Buffer.from(dxt.compress(rgba, width, height, dxt.flags.DXT3 | qualityFlag));

    case 'dxt4':
      return Buffer.from(dxt.compress(premultiplyAlpha(rgba), width, height, dxt.flags.DXT5 | qualityFlag));

    case 'dxt5':
      return Buffer.from(dxt.compress(rgba, width, height, dxt.flags.DXT5 | qualityFlag));

    case 'a8r8g8b8': {
      const out = Buffer.allocUnsafe(width * height * 4);
      for (let i = 0; i < out.length; i += 4) {
        out[i] = rgba[i + 2];     // B
        out[i + 1] = rgba[i + 1]; // G
        out[i + 2] = rgba[i];     // R
        out[i + 3] = rgba[i + 3]; // A
      }
      return out;
    }

    case 'x8r8g8b8': {
      const out = Buffer.allocUnsafe(width * height * 4);
      for (let i = 0; i < out.length; i += 4) {
        out[i] = rgba[i + 2];     // B
        out[i + 1] = rgba[i + 1]; // G
        out[i + 2] = rgba[i];     // R
        out[i + 3] = 255;         // X
      }
      return out;
    }

    case 'a1r5g5b5': {
      const pixelCount = width * height;
      const out = Buffer.allocUnsafe(pixelCount * 2);
      for (let p = 0; p < pixelCount; p++) {
        const src = p * 4;
        const r5 = Math.round(rgba[src] * 31 / 255) & 0x1f;
        const g5 = Math.round(rgba[src + 1] * 31 / 255) & 0x1f;
        const b5 = Math.round(rgba[src + 2] * 31 / 255) & 0x1f;
        const a1 = rgba[src + 3] >= 128 ? 1 : 0;
        const val = (a1 << 15) | (r5 << 10) | (g5 << 5) | b5;
        out[p * 2] = val & 0xff;
        out[p * 2 + 1] = (val >> 8) & 0xff;
      }
      return out;
    }

    case 'a4r4g4b4': {
      const pixelCount = width * height;
      const out = Buffer.allocUnsafe(pixelCount * 2);
      for (let p = 0; p < pixelCount; p++) {
        const src = p * 4;
        const r4 = Math.round(rgba[src] * 15 / 255) & 0x0f;
        const g4 = Math.round(rgba[src + 1] * 15 / 255) & 0x0f;
        const b4 = Math.round(rgba[src + 2] * 15 / 255) & 0x0f;
        const a4 = Math.round(rgba[src + 3] * 15 / 255) & 0x0f;
        const val = (a4 << 12) | (r4 << 8) | (g4 << 4) | b4;
        out[p * 2] = val & 0xff;
        out[p * 2 + 1] = (val >> 8) & 0xff;
      }
      return out;
    }

    default:
      throw new Error(`Unsupported target format: ${format}`);
  }
}

function getFallbackFormat(format) {
  if (format === 'dxt1' || format === 'a1r5g5b5' || format === 'x8r8g8b8') {
    return 'a1r5g5b5';
  }
  return 'a4r4g4b4';
}

function encodeNtfBlock({ nameBytes, width, height, format, mipMap, rgba, quality = DEFAULT_QUALITY }) {
  const safeNameBytes = nameBytes && Buffer.isBuffer(nameBytes)
    ? nameBytes
    : Buffer.from(nameBytes || '', 'latin1');

  const d3dFormat = FORMAT_TO_D3D[format];
  if (!d3dFormat) {
    throw new Error(`Unsupported NTF format: ${format}`);
  }

  const header = Buffer.allocUnsafe(4 + safeNameBytes.length + 20);
  let offset = 0;
  header.writeInt32LE(safeNameBytes.length, offset);
  offset += 4;
  if (safeNameBytes.length > 0) {
    safeNameBytes.copy(header, offset);
    offset += safeNameBytes.length;
  }

  NTF_SIGNATURE.copy(header, offset);
  offset += 3;
  header.writeUInt8(NTF_VERSION_PLAIN, offset);
  offset += 1;
  header.writeInt32LE(width, offset);
  offset += 4;
  header.writeInt32LE(height, offset);
  offset += 4;
  header.writeUInt32LE(d3dFormat, offset);
  offset += 4;
  header.writeUInt32LE(mipMap ? 1 : 0, offset);

  const chunks = [header];
  const compressed = isCompressedFormat(format);
  const fallbackFormat = getFallbackFormat(format);

  if (mipMap) {
    const levels = generateMipChain(rgba, width, height);
    for (const level of levels) {
      chunks.push(encodeSurface(level.data, level.width, level.height, format, quality));
    }

    // Knight Online NTF v3 appends a half-resolution 16-bit fallback mip chain for DXT textures
    if (compressed && levels.length > 1) {
      for (let i = 1; i < levels.length; i++) {
        const level = levels[i];
        chunks.push(encodeSurface(level.data, level.width, level.height, fallbackFormat, quality));
      }
    }
  } else {
    chunks.push(encodeSurface(rgba, width, height, format, quality));

    // Knight Online NTF v3 appends a single half-resolution 16-bit fallback surface when mipMap == 0
    if (width >= 2 && height >= 2) {
      const half = downsampleRgba2x(rgba, width, height);
      chunks.push(encodeSurface(half.data, half.width, half.height, fallbackFormat, quality));
    }
  }

  return Buffer.concat(chunks);
}

function encodeTga(rgba, width, height) {
  const header = Buffer.alloc(18);
  header[2] = 2; // uncompressed true-color image
  header.writeUInt16LE(width, 12);
  header.writeUInt16LE(height, 14);
  header[16] = 32;   // 32-bit BGRA
  header[17] = 0x28; // top-left origin + 8 alpha bits

  const pixels = encodeSurface(rgba, width, height, 'a8r8g8b8');

  const footer = Buffer.alloc(26);
  Buffer.from(TGA_SIGNATURE, 'ascii').copy(footer, 8);
  footer[25] = 0;

  return Buffer.concat([header, pixels, footer]);
}

function readInputBytesSync(input, label) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  if (typeof input === 'string') {
    return fs.readFileSync(input);
  }
  throw new TypeError(`${label || 'Input'} must be a file path (string) or Buffer`);
}

function readPng(input) {
  const buf = readInputBytesSync(input, 'PNG input');
  const parsed = PNG.sync.read(buf);
  return {
    width: parsed.width,
    height: parsed.height,
    data: parsed.data
  };
}

function inspectDxtReference(input) {
  const buffer = readInputBytesSync(input, 'DXT reference');
  const label = typeof input === 'string' ? input : '<Buffer>';

  if (
    buffer.length >= TGA_SIGNATURE.length + 1 &&
    buffer.subarray(buffer.length - TGA_SIGNATURE.length - 1, buffer.length - 1).toString() === TGA_SIGNATURE
  ) {
    return {
      kind: 'tga',
      format: 'tga',
      version: 0,
      mipMap: 0,
      nameBytes: Buffer.alloc(0)
    };
  }

  if (buffer.length < 24) {
    throw new Error(`Invalid DXT reference file (too small): ${label}`);
  }

  const nameLength = buffer.readInt32LE(0);
  if (nameLength < 0 || nameLength > 200 || 4 + nameLength + 20 > buffer.length) {
    throw new Error(`Invalid DXT reference header (nameLength=${nameLength}): ${label}`);
  }

  const nameBytes = Buffer.from(buffer.subarray(4, 4 + nameLength));
  const ntfOffset = 4 + nameLength;

  if (!buffer.subarray(ntfOffset, ntfOffset + 3).equals(NTF_SIGNATURE)) {
    throw new Error(`Invalid NTF signature in reference file: ${label}`);
  }

  const version = buffer.readUInt8(ntfOffset + 3);
  const width = buffer.readInt32LE(ntfOffset + 4);
  const height = buffer.readInt32LE(ntfOffset + 8);
  const d3dFormat = buffer.readUInt32LE(ntfOffset + 12);
  const mipMap = buffer.readUInt32LE(ntfOffset + 16) ? 1 : 0;
  const format = D3D_TO_FORMAT[d3dFormat];

  if (!format) {
    throw new Error(`Unsupported D3D format (${d3dFormat}) in reference file: ${label}`);
  }

  return {
    kind: 'ntf',
    version,
    width,
    height,
    format,
    d3dFormat,
    mipMap,
    nameBytes
  };
}

function isSupportedD3dFormat(d3dFormat) {
  return Object.prototype.hasOwnProperty.call(D3D_TO_FORMAT, d3dFormat);
}

function inspectGttReference(input) {
  const buffer = readInputBytesSync(input, 'GTT reference');
  const label = typeof input === 'string' ? input : '<Buffer>';
  const blocks = [];
  let searchFrom = 0;

  while (searchFrom < buffer.length) {
    const ntfOffset = buffer.indexOf(NTF_SIGNATURE, searchFrom);
    if (ntfOffset === -1 || ntfOffset + 20 > buffer.length) break;

    const version = buffer.readUInt8(ntfOffset + 3);
    const width = buffer.readInt32LE(ntfOffset + 4);
    const height = buffer.readInt32LE(ntfOffset + 8);
    const d3dFormat = buffer.readUInt32LE(ntfOffset + 12);
    const mipMap = buffer.readUInt32LE(ntfOffset + 16) ? 1 : 0;
    const reqSize = (width > 0 && height > 0 && width <= 8192 && height <= 8192)
      ? topLevelSize(width, height, d3dFormat)
      : 0;

    if (
      version >= 1 &&
      version <= 16 &&
      reqSize > 0 &&
      isSupportedD3dFormat(d3dFormat) &&
      ntfOffset + 20 + reqSize <= buffer.length
    ) {
      blocks.push({
        index: blocks.length,
        version,
        width,
        height,
        d3dFormat,
        format: D3D_TO_FORMAT[d3dFormat],
        mipMap
      });
      searchFrom = ntfOffset + 20 + reqSize;
    } else {
      searchFrom = ntfOffset + 1;
    }
  }

  if (blocks.length === 0) {
    throw new Error(`No valid NTF textures found in GTT reference file: ${label}`);
  }

  return { kind: 'gtt', blocks };
}

async function repackDxtToBuffer(referenceInput, pngInput, options = {}) {
  const ref = inspectDxtReference(referenceInput);
  const png = readPng(pngInput);
  const quality = normalizeQuality(options.quality);

  let outBuffer;
  let targetFormat;

  if (ref.kind === 'tga') {
    outBuffer = encodeTga(png.data, png.width, png.height);
    targetFormat = 'tga';
  } else {
    targetFormat = resolveTargetFormat(ref.format, options.minFormat, options.maxFormat);
    outBuffer = encodeNtfBlock({
      nameBytes: ref.nameBytes,
      width: png.width,
      height: png.height,
      format: targetFormat,
      mipMap: ref.mipMap,
      rgba: png.data,
      quality
    });
  }

  const meta = {
    originalFormat: ref.format,
    format: targetFormat,
    quality,
    version: ref.kind === 'tga' ? 0 : NTF_VERSION_PLAIN,
    width: png.width,
    height: png.height,
    mipMap: ref.mipMap,
    buffer: outBuffer
  };

  if (typeof referenceInput === 'string') meta.reference = referenceInput;
  if (typeof pngInput === 'string') meta.png = pngInput;

  return meta;
}

async function repackDxtToStream(referenceInput, pngInput, options = {}) {
  const { buffer, ...meta } = await repackDxtToBuffer(referenceInput, pngInput, options);
  return {
    ...meta,
    stream: Readable.from([buffer])
  };
}

async function repackDxtToFile(referenceInput, pngInput, outputFile, options = {}) {
  const { buffer, ...meta } = await repackDxtToBuffer(referenceInput, pngInput, options);
  const resolvedOutput = path.resolve(outputFile);
  fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true });
  await fs.promises.writeFile(resolvedOutput, buffer);

  return {
    ...meta,
    output: resolvedOutput
  };
}

async function repackGttToBuffer(referenceInput, pngInputs, options = {}) {
  const ref = inspectGttReference(referenceInput);
  const quality = normalizeQuality(options.quality);
  const refLabel = typeof referenceInput === 'string' ? referenceInput : '<Buffer>';

  if (!Array.isArray(pngInputs) || pngInputs.length !== ref.blocks.length) {
    throw new Error(`Expected ${ref.blocks.length} PNG inputs for GTT "${refLabel}", received ${Array.isArray(pngInputs) ? pngInputs.length : 0}`);
  }

  const encodedBlocks = [];
  const blockSummaries = [];
  const blockCache = new Map();

  for (let i = 0; i < ref.blocks.length; i++) {
    const blockRef = ref.blocks[i];
    const pngInput = pngInputs[i];
    const targetFormat = resolveTargetFormat(blockRef.format, options.minFormat, options.maxFormat);

    // Deduplicate byte-identical PNG blocks inside the same .gtt to skip redundant compression
    const pngBytes = readInputBytesSync(pngInput, `PNG input [${i}]`);
    const pngHash = crypto.createHash('sha1').update(pngBytes).digest('hex');
    const cacheKey = `${pngHash}|${targetFormat}|${blockRef.mipMap}|${quality}`;

    let cached = blockCache.get(cacheKey);
    if (!cached) {
      const parsed = PNG.sync.read(pngBytes);
      const encoded = encodeNtfBlock({
        nameBytes: Buffer.alloc(0),
        width: parsed.width,
        height: parsed.height,
        format: targetFormat,
        mipMap: blockRef.mipMap,
        rgba: parsed.data,
        quality
      });
      cached = { encoded, width: parsed.width, height: parsed.height };
      blockCache.set(cacheKey, cached);
    }

    encodedBlocks.push(cached.encoded);
    blockSummaries.push({
      index: i,
      originalFormat: blockRef.format,
      format: targetFormat,
      width: cached.width,
      height: cached.height
    });
  }

  const outBuffer = Buffer.concat(encodedBlocks);
  const meta = {
    blocks: blockSummaries.length,
    version: NTF_VERSION_PLAIN,
    format: blockSummaries[0] ? blockSummaries[0].format : 'unknown',
    quality,
    width: blockSummaries[0] ? blockSummaries[0].width : 0,
    height: blockSummaries[0] ? blockSummaries[0].height : 0,
    buffer: outBuffer
  };

  if (typeof referenceInput === 'string') meta.reference = referenceInput;

  return meta;
}

async function repackGttToStream(referenceInput, pngInputs, options = {}) {
  const { buffer, ...meta } = await repackGttToBuffer(referenceInput, pngInputs, options);
  return {
    ...meta,
    stream: Readable.from([buffer])
  };
}

async function repackGttToFile(referenceInput, pngInputs, outputFile, options = {}) {
  const { buffer, ...meta } = await repackGttToBuffer(referenceInput, pngInputs, options);
  const resolvedOutput = path.resolve(outputFile);
  fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true });
  await fs.promises.writeFile(resolvedOutput, buffer);

  return {
    ...meta,
    output: resolvedOutput
  };
}

const repackDxt = repackDxtToFile;
const repackGtt = repackGttToFile;

module.exports = {
  D3D_TO_FORMAT,
  DEFAULT_QUALITY,
  FORMAT_ORDER,
  FORMAT_TO_D3D,
  NTF_VERSION_PLAIN,
  QUALITY_FLAGS,
  QUALITY_LEVELS,
  downsampleRgba2x,
  encodeNtfBlock,
  encodeSurface,
  encodeTga,
  generateMipChain,
  inspectDxtReference,
  inspectGttReference,
  normalizeFormatName,
  normalizeQuality,
  readPng,
  repackDxt,
  repackDxtToBuffer,
  repackDxtToFile,
  repackDxtToStream,
  repackGtt,
  repackGttToBuffer,
  repackGttToFile,
  repackGttToStream,
  resolveTargetFormat,
  validateFormatBounds
};
