const fs = require('fs');
const path = require('path');
const { isMainThread, parentPort } = require('worker_threads');
const {
  decodeNtfBlock,
  dxtToPngFile,
  readGtt,
  writePng
} = require('./index.cjs');
const { repackDxtToFile, repackGttToFile } = require('./encoder.cjs');

function prepareOutput(outputPath, force) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  if (force && fs.existsSync(outputPath)) {
    fs.unlinkSync(outputPath);
  }
}

async function executeTask(task) {
  switch (task.type) {
    case 'dxt-to-png': {
      prepareOutput(task.outputPath, task.force);
      const result = await dxtToPngFile(task.inputPath, task.outputPath);
      return [result];
    }

    case 'gtt-to-png': {
      const gttData = await readGtt(task.inputPath);
      const results = [];

      for (const item of task.items) {
        const block = gttData.blocks[item.index];
        if (!block) continue;

        prepareOutput(item.outputPath, task.force);
        const decoded = decodeNtfBlock(gttData.buffer, block.ntfOffset, block.endOffset);
        const writtenPath = await writePng(decoded.data, decoded.width, decoded.height, item.outputPath);

        results.push({
          file: task.inputPath,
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

    case 'repack-dxt': {
      prepareOutput(task.outputPath, task.force);
      const result = await repackDxtToFile(task.referencePath, task.pngPath, task.outputPath, {
        minFormat: task.minFormat,
        maxFormat: task.maxFormat,
        quality: task.quality
      });
      return [result];
    }

    case 'repack-gtt': {
      prepareOutput(task.outputPath, task.force);
      const result = await repackGttToFile(task.referencePath, task.pngPaths, task.outputPath, {
        minFormat: task.minFormat,
        maxFormat: task.maxFormat,
        quality: task.quality
      });
      return [result];
    }

    default:
      throw new Error(`Unknown worker task type: ${task.type}`);
  }
}

if (!isMainThread && parentPort) {
  parentPort.on('message', async msg => {
    try {
      const results = await executeTask(msg.task);
      parentPort.postMessage({ id: msg.id, ok: true, results });
    } catch (err) {
      parentPort.postMessage({ id: msg.id, ok: false, error: err && err.message ? err.message : String(err) });
    }
  });
}

module.exports = {
  executeTask
};
