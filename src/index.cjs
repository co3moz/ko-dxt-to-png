const dxt = require('dxt-js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');
const { PNG } = require('pngjs');
const { decryptTextureData, topLevelSize } = require('./decryption.cjs');
const {
  DEFAULT_QUALITY,
  FORMAT_ORDER,
  QUALITY_LEVELS,
  encodeNtfBlock,
  encodeTga,
  inspectDxtReference,
  inspectGttReference,
  repackDxt,
  repackDxtToBuffer,
  repackDxtToFile,
  repackDxtToStream,
  repackGtt,
  repackGttToBuffer,
  repackGttToFile,
  repackGttToStream,
  resolveTargetFormat
} = require('./encoder.cjs');

const TGA = require('tga');
const tgaSignature = 'TRUEVISION-XFILE.';
const NTF_SIGNATURE = Buffer.from('NTF');

async function toInputBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  if (typeof input === 'string') {
    return fs.promises.readFile(input);
  }
  throw new TypeError('Input must be a file path (string) or Buffer');
}

function isSupportedTypeData(typeData) {
  const fourCC = typeData.subarray(0, 4).toString('ascii');
  if (
    fourCC === 'DXT1' ||
    fourCC === 'DXT2' ||
    fourCC === 'DXT3' ||
    fourCC === 'DXT4' ||
    fourCC === 'DXT5'
  ) {
    return true;
  }
  const d3dFormat = typeData.readUInt32LE(0);
  return d3dFormat === 21 || d3dFormat === 22 || d3dFormat === 25 || d3dFormat === 26;
}

function unpremultiplyAlpha(rgba) {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) {
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
    } else if (a < 255) {
      rgba[i] = Math.min(255, Math.round((rgba[i] * 255) / a));
      rgba[i + 1] = Math.min(255, Math.round((rgba[i + 1] * 255) / a));
      rgba[i + 2] = Math.min(255, Math.round((rgba[i + 2] * 255) / a));
    }
  }
  return rgba;
}

function decodeNtfBlock(buffer, ntfOffset, blockEndOffset) {
  if (ntfOffset + 20 > buffer.length) {
    throw new Error('Truncated NTF texture header');
  }

  let offset = ntfOffset + 3; // skip the NTF signature
  const version = buffer.readUInt8(offset);
  offset += 1;

  const width = buffer.readInt32LE(offset);
  offset += 4;

  const height = buffer.readInt32LE(offset);
  offset += 4;

  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) {
    throw new Error('this game is too old, cannot have this much texture width: ' + width + ', height: ' + height);
  }

  const typeData = buffer.subarray(offset, offset + 8);
  offset += 8;

  const rawEnd = blockEndOffset !== undefined ? blockEndOffset : buffer.length;
  let crop = buffer.subarray(offset, rawEnd);
  let format = 'unknown';
  const d3dFormat = typeData.readUInt32LE(0);
  const reqSize = topLevelSize(width, height, d3dFormat);

  crop = decryptTextureData(version, width, height, d3dFormat, crop);

  if (typeData.toString().indexOf('DXT1') != -1) {
    crop = Buffer.from(dxt.decompress(crop, width, height, dxt.flags.DXT1));
    format = 'dxt1';
  } else if (typeData.toString().indexOf('DXT2') != -1) {
    crop = unpremultiplyAlpha(Buffer.from(dxt.decompress(crop, width, height, dxt.flags.DXT3)));
    format = 'dxt2';
  } else if (typeData.toString().indexOf('DXT3') != -1) {
    crop = Buffer.from(dxt.decompress(crop, width, height, dxt.flags.DXT3));
    format = 'dxt3';
  } else if (typeData.toString().indexOf('DXT4') != -1) {
    crop = unpremultiplyAlpha(Buffer.from(dxt.decompress(crop, width, height, dxt.flags.DXT5)));
    format = 'dxt4';
  } else if (typeData.toString().indexOf('DXT5') != -1) {
    crop = Buffer.from(dxt.decompress(crop, width, height, dxt.flags.DXT5));
    format = 'dxt5';
  } else if (typeData[0] == 21) { // a8r8g8b8
    const pixelBuf = Buffer.from(crop.subarray(0, reqSize || crop.length));
    for (let i = 0; i < pixelBuf.length; i += 4) {
      const t = pixelBuf[i + 2];
      pixelBuf[i + 2] = pixelBuf[i];
      pixelBuf[i] = t;
    }
    crop = pixelBuf;
    format = 'a8r8g8b8';
  } else if (typeData[0] == 22) { // x8r8g8b8
    const pixelBuf = Buffer.from(crop.subarray(0, reqSize || crop.length));
    for (let i = 0; i < pixelBuf.length; i += 4) {
      const t = pixelBuf[i + 2];
      pixelBuf[i + 2] = pixelBuf[i];
      pixelBuf[i] = t;
      pixelBuf[i + 3] = 255;
    }
    crop = pixelBuf;
    format = 'x8r8g8b8';
  } else if (typeData[0] == 25) { // a1r5g5b5
    const src = crop.subarray(0, reqSize || crop.length);
    const temp = Buffer.allocUnsafe(src.length * 2); // 16 bit -> 32 bit
    let k = 0;
    for (let i = 0; i < src.length; i += 2) {
      const a = (src[i + 1] << 8) + src[i];

      temp[k++] = Math.floor(((a >> 10) & 0b11111) * 255 / 31);
      temp[k++] = Math.floor(((a >> 5) & 0b11111) * 255 / 31);
      temp[k++] = Math.floor((a & 0b11111) * 255 / 31);
      temp[k++] = a >> 15 ? 255 : 0;
    }
    crop = temp;
    format = 'a1r5g5b5';
  } else if (typeData[0] == 26) { // a4r4g4b4
    const src = crop.subarray(0, reqSize || crop.length);
    const temp = Buffer.allocUnsafe(src.length * 2); // 16 bit -> 32 bit
    let k = 0;
    for (let i = 0; i < src.length; i += 2) {
      const a = (src[i + 1] << 8) + src[i];

      temp[k++] = ((a >> 8) & 0xf) * 17;
      temp[k++] = ((a >> 4) & 0xf) * 17;
      temp[k++] = (a & 0xf) * 17;
      temp[k++] = ((a >> 12) & 0xf) * 17;
    }
    crop = temp;
    format = 'a4r4g4b4';
  } else {
    throw new Error('Unsupported file! [' + typeData.join(', ') + ']');
  }

  return { width, height, format, data: crop };
}

function findNtfBlocks(buffer) {
  const blocks = [];
  let searchFrom = 0;

  while (searchFrom < buffer.length) {
    const ntfOffset = buffer.indexOf(NTF_SIGNATURE, searchFrom);
    if (ntfOffset === -1 || ntfOffset + 20 > buffer.length) break;

    const version = buffer.readUInt8(ntfOffset + 3);
    const width = buffer.readInt32LE(ntfOffset + 4);
    const height = buffer.readInt32LE(ntfOffset + 8);
    const typeData = buffer.subarray(ntfOffset + 12, ntfOffset + 20);
    const d3dFormat = typeData.readUInt32LE(0);
    const reqSize = (width > 0 && height > 0 && width <= 8192 && height <= 8192)
      ? topLevelSize(width, height, d3dFormat)
      : 0;

    const validHeader =
      version >= 1 &&
      version <= 16 &&
      reqSize > 0 &&
      isSupportedTypeData(typeData) &&
      ntfOffset + 20 + reqSize <= buffer.length;

    if (!validHeader) {
      searchFrom = ntfOffset + 1;
      continue;
    }

    blocks.push({
      index: blocks.length,
      ntfOffset,
      pixelOffset: ntfOffset + 20,
      version,
      width,
      height,
      d3dFormat,
      requiredSize: reqSize
    });

    searchFrom = ntfOffset + 20 + reqSize;
  }

  for (let i = 0; i < blocks.length; i++) {
    const next = blocks[i + 1];
    blocks[i].endOffset = next
      ? Math.max(blocks[i].pixelOffset + blocks[i].requiredSize, next.ntfOffset - 4)
      : buffer.length;
  }

  return blocks;
}

function createPngStream(rgba, width, height) {
  let started = false;
  const output = new PassThrough();
  const originalRead = output._read.bind(output);

  output._read = function (size) {
    if (!started) {
      started = true;
      const png = new PNG({ width, height });
      png.data = rgba;
      const packed = png.pack();
      packed.on('error', err => output.destroy(err));
      packed.pipe(output);
    }
    return originalRead(size);
  };

  return output;
}

function encodePngBuffer(rgba, width, height) {
  const png = new PNG({ width, height });
  png.data = rgba;
  return PNG.sync.write(png);
}

function writePng(rgba, width, height, outputLocation) {
  return new Promise((resolve, reject) => {
    const resolvedOutput = path.resolve(outputLocation);
    fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true });

    createPngStream(rgba, width, height)
      .pipe(fs.createWriteStream(resolvedOutput))
      .on('error', reject)
      .on('finish', () => resolve(resolvedOutput));
  });
}

async function decodeDxt(input) {
  const buffer = await toInputBuffer(input);
  const fileMeta = typeof input === 'string' ? { file: input } : {};

  if (
    buffer.length >= tgaSignature.length + 1 &&
    buffer.subarray(buffer.length - tgaSignature.length - 1, buffer.length - 1).toString() === tgaSignature
  ) {
    const tga = new TGA(buffer);
    return {
      ...fileMeta,
      name: '',
      format: 'tga',
      width: tga.width,
      height: tga.height,
      data: Buffer.from(tga.pixels)
    };
  }

  let offset = 0;
  const nameLength = buffer.readInt32LE(offset);
  offset += 4;

  if (nameLength < 0 || nameLength > 200) {
    throw new Error('name cannot be longer than 200, probably this file is invalid, len: ' + nameLength);
  }

  const name = buffer.subarray(offset, offset + nameLength).toString();
  offset += nameLength;

  const decoded = decodeNtfBlock(buffer, offset, buffer.length);
  return {
    ...fileMeta,
    name,
    format: decoded.format,
    width: decoded.width,
    height: decoded.height,
    data: decoded.data
  };
}

async function dxtToPngBuffer(input) {
  const { data, ...meta } = await decodeDxt(input);
  return {
    ...meta,
    buffer: encodePngBuffer(data, meta.width, meta.height)
  };
}

async function dxtToPngStream(input) {
  const { data, ...meta } = await decodeDxt(input);
  return {
    ...meta,
    stream: createPngStream(data, meta.width, meta.height)
  };
}

async function dxtToPngFile(input, outputLocation) {
  const { data, ...meta } = await decodeDxt(input);

  let targetOutput;
  if (outputLocation) {
    targetOutput = path.resolve(outputLocation);
  } else {
    const baseName = typeof input === 'string' ? path.basename(input, path.extname(input)) : 'texture';
    targetOutput = path.resolve(os.tmpdir(), `${baseName}_${Date.now()}_${(Math.random() * 1000) >>> 0}.png`);
  }

  const writtenPath = await writePng(data, meta.width, meta.height, targetOutput);
  return {
    ...meta,
    output: writtenPath
  };
}

async function readGtt(input) {
  const buffer = await toInputBuffer(input);
  const blocks = findNtfBlocks(buffer);

  if (blocks.length === 0) {
    const label = typeof input === 'string' ? input : '<Buffer>';
    throw new Error('No valid NTF textures found in GTT file: ' + label);
  }

  return { buffer, blocks };
}

function selectGttBlocks(blocks, options = {}) {
  if (options && typeof options.index === 'number') {
    const found = blocks.find(b => b.index === options.index);
    if (!found) {
      throw new RangeError(`GTT texture index ${options.index} out of range (0..${blocks.length - 1})`);
    }
    return [found];
  }

  if (options && Array.isArray(options.indices)) {
    return options.indices.map(idx => {
      const found = blocks.find(b => b.index === idx);
      if (!found) {
        throw new RangeError(`GTT texture index ${idx} out of range (0..${blocks.length - 1})`);
      }
      return found;
    });
  }

  return blocks;
}

async function decodeGtt(input, options = {}) {
  const { buffer, blocks } = await readGtt(input);
  const selected = selectGttBlocks(blocks, options);
  const fileMeta = typeof input === 'string' ? { file: input } : {};

  return selected.map(block => {
    const decoded = decodeNtfBlock(buffer, block.ntfOffset, block.endOffset);
    return {
      ...fileMeta,
      index: block.index,
      name: '',
      format: decoded.format,
      width: decoded.width,
      height: decoded.height,
      data: decoded.data
    };
  });
}

async function gttToPngBuffer(input, options = {}) {
  const decodedList = await decodeGtt(input, options);
  return decodedList.map(({ data, ...meta }) => ({
    ...meta,
    buffer: encodePngBuffer(data, meta.width, meta.height)
  }));
}

async function gttToPngStream(input, options = {}) {
  const decodedList = await decodeGtt(input, options);
  return decodedList.map(({ data, ...meta }) => ({
    ...meta,
    stream: createPngStream(data, meta.width, meta.height)
  }));
}

async function gttToPngFile(input, outputLocationOrResolver, options = {}) {
  const { buffer, blocks } = await readGtt(input);
  const selected = selectGttBlocks(blocks, options);
  const fileMeta = typeof input === 'string' ? { file: input } : {};
  const results = [];

  for (const block of selected) {
    let targetOutput;

    if (typeof outputLocationOrResolver === 'function') {
      targetOutput = outputLocationOrResolver(block.index, blocks.length, block);
      if (!targetOutput) continue;
    } else if (typeof outputLocationOrResolver === 'string') {
      const ext = path.extname(outputLocationOrResolver) || '.png';
      const stem = path.basename(outputLocationOrResolver, ext);
      targetOutput = path.join(path.dirname(outputLocationOrResolver), `${stem}_${block.index}${ext}`);
    } else {
      const base = typeof input === 'string' ? path.basename(input, path.extname(input)) : 'gtt';
      targetOutput = path.resolve(os.tmpdir(), `${base}_${block.index}_${Date.now()}_${(Math.random() * 1000) >>> 0}.png`);
    }

    const decoded = decodeNtfBlock(buffer, block.ntfOffset, block.endOffset);
    const writtenPath = await writePng(decoded.data, decoded.width, decoded.height, targetOutput);

    results.push({
      ...fileMeta,
      index: block.index,
      name: '',
      format: decoded.format,
      width: decoded.width,
      height: decoded.height,
      output: writtenPath
    });
  }

  return results;
}

// Default export remains callable for backwards compatibility while exposing all named APIs
module.exports = dxtToPngFile;

// Primary DXT -> PNG APIs
module.exports.dxtToPngFile = dxtToPngFile;
module.exports.dxtToPngBuffer = dxtToPngBuffer;
module.exports.dxtToPngStream = dxtToPngStream;
module.exports.dxtToPng = dxtToPngFile; // backwards-compatible alias
module.exports.decodeDxt = decodeDxt;

// Primary GTT -> PNG APIs
module.exports.gttToPngFile = gttToPngFile;
module.exports.gttToPngBuffer = gttToPngBuffer;
module.exports.gttToPngStream = gttToPngStream;
module.exports.gttToPng = gttToPngFile; // backwards-compatible alias
module.exports.decodeGtt = decodeGtt;

// Repack PNG -> DXT / GTT APIs
module.exports.repackDxtToFile = repackDxtToFile;
module.exports.repackDxtToBuffer = repackDxtToBuffer;
module.exports.repackDxtToStream = repackDxtToStream;
module.exports.repackDxt = repackDxt;
module.exports.repackGttToFile = repackGttToFile;
module.exports.repackGttToBuffer = repackGttToBuffer;
module.exports.repackGttToStream = repackGttToStream;
module.exports.repackGtt = repackGtt;

// Low-level utilities & constants
module.exports.DEFAULT_QUALITY = DEFAULT_QUALITY;
module.exports.FORMAT_ORDER = FORMAT_ORDER;
module.exports.QUALITY_LEVELS = QUALITY_LEVELS;
module.exports.createPngStream = createPngStream;
module.exports.decodeNtfBlock = decodeNtfBlock;
module.exports.encodeNtfBlock = encodeNtfBlock;
module.exports.encodePngBuffer = encodePngBuffer;
module.exports.encodeTga = encodeTga;
module.exports.findNtfBlocks = findNtfBlocks;
module.exports.inspectDxtReference = inspectDxtReference;
module.exports.inspectGttReference = inspectGttReference;
module.exports.readGtt = readGtt;
module.exports.resolveTargetFormat = resolveTargetFormat;
module.exports.writePng = writePng;
