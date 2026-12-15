const dxt = require('dxt-js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PNG } = require('pngjs');
const { decryptTextureData, topLevelSize } = require('./decryption.cjs');
const {
  FORMAT_ORDER,
  encodeNtfBlock,
  encodeTga,
  inspectDxtReference,
  inspectGttReference,
  repackDxt,
  repackGtt,
  resolveTargetFormat
} = require('./encoder.cjs');

const TGA = require('tga');
const tgaSignature = 'TRUEVISION-XFILE.';
const NTF_SIGNATURE = Buffer.from('NTF');

function isSupportedTypeData(typeData) {
  const fourCC = typeData.subarray(0, 4).toString('ascii');
  if (fourCC === 'DXT1' || fourCC === 'DXT3' || fourCC === 'DXT5') {
    return true;
  }
  const d3dFormat = typeData.readUInt32LE(0);
  return d3dFormat === 21 || d3dFormat === 22 || d3dFormat === 25 || d3dFormat === 26;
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
  } else if (typeData.toString().indexOf('DXT3') != -1) {
    crop = Buffer.from(dxt.decompress(crop, width, height, dxt.flags.DXT3));
    format = 'dxt3';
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

function writePng(rgba, width, height, outputLocation) {
  return new Promise((resolve, reject) => {
    const png = new PNG({ width, height });
    png.data = rgba;
    const resolvedOutput = path.resolve(outputLocation);

    png.pack()
      .pipe(fs.createWriteStream(resolvedOutput))
      .on('error', reject)
      .on('finish', () => resolve(resolvedOutput));
  });
}

function readGtt(file) {
  return new Promise((resolve, reject) => {
    fs.readFile(file, (err, buffer) => {
      if (err) return reject(err);

      const blocks = findNtfBlocks(buffer);
      if (blocks.length === 0) {
        return reject(new Error('No valid NTF textures found in GTT file: ' + file));
      }

      resolve({ buffer, blocks });
    });
  });
}

async function gttToPng(file, outputLocationOrResolver) {
  const { buffer, blocks } = await readGtt(file);
  const results = [];

  for (const block of blocks) {
    let targetOutput;

    if (typeof outputLocationOrResolver === 'function') {
      targetOutput = outputLocationOrResolver(block.index, blocks.length, block);
      if (!targetOutput) continue;
    } else if (typeof outputLocationOrResolver === 'string') {
      const ext = path.extname(outputLocationOrResolver) || '.png';
      const stem = path.basename(outputLocationOrResolver, ext);
      targetOutput = path.join(path.dirname(outputLocationOrResolver), `${stem}_${block.index}${ext}`);
    } else {
      const base = path.basename(file, path.extname(file));
      targetOutput = path.resolve(os.tmpdir(), `${base}_${block.index}_${Date.now()}_${(Math.random() * 1000) >>> 0}.png`);
    }

    const decoded = decodeNtfBlock(buffer, block.ntfOffset, block.endOffset);
    const writtenPath = await writePng(decoded.data, decoded.width, decoded.height, targetOutput);

    results.push({
      file,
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

function dxtToPng(file, outputLocation) {
  return new Promise((resolve, reject) => {
    fs.readFile(file, (err, buffer) => {
      if (err) return reject(err);

      if (buffer.subarray(buffer.length - tgaSignature.length - 1, buffer.length - 1).toString() == tgaSignature) {
        const tga = new TGA(buffer);
        writePng(Buffer.from(tga.pixels), tga.width, tga.height, outputLocation)
          .then(() => {
            resolve({ file, name: '', format: 'tga', width: tga.width, height: tga.height });
          })
          .catch(reject);
        return;
      }

      let offset = 0;
      const nameLength = buffer.readInt32LE(offset);
      offset += 4;

      if (nameLength < 0 || nameLength > 200) {
        return reject(new Error('name cannot be longer than 200, probably this file is invalid, len: ' + nameLength));
      }

      const name = buffer.subarray(offset, offset + nameLength).toString();
      offset += nameLength;

      let decoded;
      try {
        decoded = decodeNtfBlock(buffer, offset, buffer.length);
      } catch (error) {
        return reject(error);
      }

      const targetOutput = outputLocation
        ? path.resolve(outputLocation)
        : path.resolve(os.tmpdir(), path.basename(file, '.dxt') + '_' + Date.now() + '_' + ((Math.random() * 1000) >>> 0) + '.png');

      writePng(decoded.data, decoded.width, decoded.height, targetOutput)
        .then(writtenPath => {
          resolve({
            file,
            name,
            format: decoded.format,
            width: decoded.width,
            height: decoded.height,
            output: writtenPath
          });
        })
        .catch(reject);
    });
  });
}

dxtToPng.FORMAT_ORDER = FORMAT_ORDER;
dxtToPng.decodeNtfBlock = decodeNtfBlock;
dxtToPng.encodeNtfBlock = encodeNtfBlock;
dxtToPng.encodeTga = encodeTga;
dxtToPng.findNtfBlocks = findNtfBlocks;
dxtToPng.gttToPng = gttToPng;
dxtToPng.inspectDxtReference = inspectDxtReference;
dxtToPng.inspectGttReference = inspectGttReference;
dxtToPng.readGtt = readGtt;
dxtToPng.repackDxt = repackDxt;
dxtToPng.repackGtt = repackGtt;
dxtToPng.resolveTargetFormat = resolveTargetFormat;
dxtToPng.writePng = writePng;

module.exports = dxtToPng;
