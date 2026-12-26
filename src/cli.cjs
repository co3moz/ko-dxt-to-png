const { Command } = require('commander');
const { Worker } = require('worker_threads');
const os = require('os');
const dxtToPNG = require('./index.cjs');
const {
  DEFAULT_QUALITY,
  FORMAT_ORDER,
  QUALITY_LEVELS,
  inspectGttReference,
  normalizeQuality,
  validateFormatBounds
} = require('./encoder.cjs');
const { executeTask } = require('./worker.cjs');
const path = require('path');
const fs = require('fs');
const pkg = require('../package.json');

const DEFAULT_THREADS = 2;
const WORKER_SCRIPT = path.join(__dirname, 'worker.cjs');

const EXAMPLES_TEXT = [
  'Examples:',
  '  npx ko-dxt-to-png file.dxt',
  '  npx ko-dxt-to-png file.dxt -o test.png',
  '  npx ko-dxt-to-png "./**/*.dxt"',
  '  npx ko-dxt-to-png "./**/*.dxt" -o output',
  '  npx ko-dxt-to-png "./**/*.dxt" -o "output/**/*.test.png"',
  '  npx ko-dxt-to-png "./**/*.dxt" -o "output/*.png"',
  '  npx ko-dxt-to-png "./**/*.dxt" -o output -I',
  '  npx ko-dxt-to-png "./dtex/**/*.gtt" -o hd',
  '  npx ko-dxt-to-png --from-file list.txt -o output',
  '  npx ko-dxt-to-png @list.txt -o output',
  '  npx ko-dxt-to-png "./**/*.{dxt,gtt}" --repack output_4x -o output_dxt',
  '  npx ko-dxt-to-png "./**/*.{dxt,gtt}" --repack output_4x -o output_dxt --min-format dxt3 --max-format dxt5 --quality fast --thread 4'
].join('\n');

function parseThreadCount(rawValue) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return DEFAULT_THREADS;
  }

  const str = String(rawValue).trim().toLowerCase();
  if (str === 'auto' || str === 'max') {
    const cpuCount = typeof os.availableParallelism === 'function'
      ? os.availableParallelism()
      : os.cpus().length;
    return Math.max(1, cpuCount || DEFAULT_THREADS);
  }

  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid thread count "${rawValue}". Provide a positive integer (e.g. 2, 4, 8) or "auto".`);
  }

  const parsed = Number.parseInt(str, 10);
  if (parsed < 1) {
    throw new Error(`Invalid thread count "${rawValue}". Must be at least 1.`);
  }

  return parsed;
}

function normalizeOutputKey(outputPath) {
  return process.platform === 'win32' || process.platform === 'darwin'
    ? outputPath.toLowerCase()
    : outputPath;
}

async function runTasksWithPool(tasks, threadCount, onComplete) {
  if (tasks.length === 0) return;

  const effectiveThreads = Math.min(threadCount, tasks.length);

  if (effectiveThreads <= 1) {
    for (let i = 0; i < tasks.length; i++) {
      try {
        const results = await executeTask(tasks[i]);
        onComplete(tasks[i], { ok: true, results });
      } catch (err) {
        onComplete(tasks[i], { ok: false, error: err && err.message ? err.message : String(err) });
      }
    }
    return;
  }

  await new Promise((resolve, reject) => {
    const workers = [];
    let nextTaskIndex = 0;
    let finishedCount = 0;
    let settled = false;

    function cleanup() {
      for (const worker of workers) {
        worker.terminate().catch(() => {});
      }
    }

    function dispatchNext(worker) {
      if (nextTaskIndex >= tasks.length) {
        worker.terminate().catch(() => {});
        return;
      }
      const taskId = nextTaskIndex++;
      worker.postMessage({ id: taskId, task: tasks[taskId] });
    }

    for (let w = 0; w < effectiveThreads; w++) {
      const worker = new Worker(WORKER_SCRIPT);
      workers.push(worker);

      worker.on('message', msg => {
        if (settled) return;
        const task = tasks[msg.id];
        if (msg.ok) {
          onComplete(task, { ok: true, results: msg.results });
        } else {
          onComplete(task, { ok: false, error: msg.error });
        }

        finishedCount++;
        if (finishedCount === tasks.length) {
          settled = true;
          cleanup();
          resolve();
        } else {
          dispatchNext(worker);
        }
      });

      worker.on('error', err => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      });

      dispatchNext(worker);
    }
  });
}

function isGttFile(filePath) {
  return path.extname(filePath).toLowerCase() === '.gtt';
}

function hasGlobMagic(str) {
  return /[*?[\]{}]/.test(str);
}

function escapeRegExpChar(ch) {
  return ch.replace(/[.+^$|\\()]/g, '\\$&');
}

function globToRegExpBody(pattern) {
  let out = '';
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // Collapse consecutive stars
        while (pattern[i + 1] === '*') i++;

        if (pattern[i + 1] === '/') {
          out += '(?:.+/)?';
          i += 2;
          continue;
        }
        out += '.*';
        i++;
        continue;
      }
      out += '[^/]*';
      i++;
      continue;
    }

    if (ch === '?') {
      out += '[^/]';
      i++;
      continue;
    }

    if (ch === '[') {
      const closeIdx = pattern.indexOf(']', i + 1);
      if (closeIdx !== -1) {
        let content = pattern.slice(i + 1, closeIdx);
        if (content.startsWith('!')) {
          content = '^' + content.slice(1);
        }
        out += '[' + content + ']';
        i = closeIdx + 1;
        continue;
      }
      out += '\\[';
      i++;
      continue;
    }

    if (ch === '{') {
      let depth = 1;
      let j = i + 1;
      const parts = [];
      let current = '';

      while (j < pattern.length && depth > 0) {
        const c = pattern[j];
        if (c === '{') {
          depth++;
          current += c;
        } else if (c === '}') {
          depth--;
          if (depth === 0) {
            parts.push(current);
          } else {
            current += c;
          }
        } else if (c === ',' && depth === 1) {
          parts.push(current);
          current = '';
        } else {
          current += c;
        }
        j++;
      }

      if (depth === 0 && parts.length > 0) {
        out += '(?:' + parts.map(part => globToRegExpBody(part)).join('|') + ')';
        i = j;
        continue;
      }

      out += '\\{';
      i++;
      continue;
    }

    out += escapeRegExpChar(ch);
    i++;
  }

  return out;
}

function globToRegExp(pattern) {
  return new RegExp('^' + globToRegExpBody(pattern) + '$', 'i');
}

function splitGlobPattern(rawPattern) {
  let normalized = rawPattern.replace(/\\/g, '/');

  // Remove redundant leading "./" segments unless the pattern is just "."
  while (normalized.startsWith('./') && normalized.length > 2) {
    normalized = normalized.slice(2);
  }

  const isUnixAbsolute = normalized.startsWith('/');
  const segments = normalized.split('/').filter((seg, idx) => seg.length > 0 || (idx === 0 && isUnixAbsolute));

  let firstMagicIdx = segments.findIndex(seg => hasGlobMagic(seg));
  if (firstMagicIdx === -1) {
    firstMagicIdx = segments.length;
  }

  let staticPrefix;
  if (firstMagicIdx === 0) {
    staticPrefix = '.';
  } else if (isUnixAbsolute && firstMagicIdx === 1) {
    staticPrefix = '/';
  } else {
    staticPrefix = segments.slice(0, firstMagicIdx).join('/');
    if (/^[a-zA-Z]:$/.test(staticPrefix)) {
      staticPrefix += '/';
    }
  }

  const globSegments = segments.slice(firstMagicIdx);
  const globSuffix = globSegments.join('/');
  const hasDoubleStar = globSegments.some(seg => seg.includes('**'));
  const maxDepth = hasDoubleStar ? Infinity : Math.max(0, globSegments.length - 1);

  return { staticPrefix, globSuffix, maxDepth };
}

function expandGlob(pattern, cwd) {
  const { staticPrefix, globSuffix, maxDepth } = splitGlobPattern(pattern);
  const walkRoot = path.resolve(cwd, staticPrefix);

  let rootStat;
  try {
    rootStat = fs.statSync(walkRoot);
  } catch (e) {
    return [];
  }

  if (!rootStat.isDirectory()) {
    return [];
  }

  const matcher = globToRegExp(globSuffix);
  const matched = [];

  function walk(currentDir, relPrefix, depth) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (e) {
      return;
    }

    for (const entry of entries) {
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (depth < maxDepth) {
          walk(fullPath, relPosix, depth + 1);
        }
      } else if (entry.isFile()) {
        if (matcher.test(relPosix)) {
          matched.push({
            filePath: fullPath,
            baseDir: walkRoot,
            sortKey: relPosix
          });
        }
      }
    }
  }

  walk(walkRoot, '', 0);
  matched.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  return matched.map(({ filePath, baseDir }) => ({ filePath, baseDir }));
}

function decodeTextBuffer(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  return buffer.toString('utf8');
}

function parseListFileContent(content) {
  const cleaned = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const patterns = [];

  for (const rawLine of cleaned.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (
      line.length >= 2 &&
      ((line.startsWith('"') && line.endsWith('"')) || (line.startsWith("'") && line.endsWith("'")))
    ) {
      line = line.slice(1, -1).trim();
      if (!line) continue;
    }

    patterns.push(line);
  }

  return patterns;
}

function readPatternsFromListFile(listPath, cwd) {
  if (listPath === '-') {
    return parseListFileContent(decodeTextBuffer(fs.readFileSync(0)));
  }

  const resolved = path.resolve(cwd, listPath);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (e) {
    throw new Error(`File list not found: ${listPath}`);
  }

  if (!stat.isFile()) {
    throw new Error(`File list path is not a file: ${listPath}`);
  }

  return parseListFileContent(decodeTextBuffer(fs.readFileSync(resolved)));
}

function expandInputArguments(positionalArgs, fromFiles, cwd) {
  const patterns = [];
  const errors = [];

  for (const arg of positionalArgs || []) {
    if (arg.startsWith('@') && arg.length > 1) {
      const listPath = arg.slice(1);
      try {
        patterns.push(...readPatternsFromListFile(listPath, cwd));
      } catch (err) {
        errors.push(err.message);
      }
    } else {
      patterns.push(arg);
    }
  }

  for (const listPath of fromFiles || []) {
    try {
      patterns.push(...readPatternsFromListFile(listPath, cwd));
    } catch (err) {
      errors.push(err.message);
    }
  }

  return { patterns, errors };
}

function resolveInputs(patterns, cwd) {
  const files = [];
  const errors = [];
  const seen = new Set();

  function addFile(entry) {
    const key = process.platform === 'win32' ? entry.filePath.toLowerCase() : entry.filePath;
    if (!seen.has(key)) {
      seen.add(key);
      files.push(entry);
    }
  }

  for (const pattern of patterns) {
    if (hasGlobMagic(pattern)) {
      const matched = expandGlob(pattern, cwd);
      for (const entry of matched) {
        addFile(entry);
      }
      continue;
    }

    const resolved = path.resolve(cwd, pattern);
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch (e) {
      errors.push(`File not found: ${pattern}`);
      continue;
    }

    if (stat.isDirectory()) {
      const cleanPattern = pattern.replace(/[\\/]+$/, '');
      errors.push(`"${pattern}" is a directory. Use a glob pattern such as "${cleanPattern}/**/*.dxt".`);
      continue;
    }

    if (stat.isFile()) {
      addFile({ filePath: resolved, baseDir: cwd });
    }
  }

  return { files, errors };
}

function formatPngExtension(sourceExt, preserveCase) {
  if (!preserveCase) return '.png';

  const raw = sourceExt.startsWith('.') ? sourceExt.slice(1) : sourceExt;
  if (!raw) return '.png';

  if (raw === raw.toUpperCase() && raw !== raw.toLowerCase()) {
    return '.PNG';
  }
  if (raw === raw.toLowerCase()) {
    return '.png';
  }

  const target = 'png';
  let result = '.';
  for (let i = 0; i < target.length; i++) {
    const srcChar = raw[i];
    if (srcChar && srcChar === srcChar.toUpperCase() && srcChar !== srcChar.toLowerCase()) {
      result += target[i].toUpperCase();
    } else {
      result += target[i];
    }
  }
  return result;
}

function classifyOutput(outputOption, cwd, isRepack = false) {
  if (!outputOption) {
    return { mode: 'adjacent' };
  }

  const normalized = outputOption.replace(/\\/g, '/');

  if (normalized.includes('**')) {
    const idx = normalized.indexOf('**');
    const before = normalized.slice(0, idx).replace(/\/+$/, '');
    const after = normalized.slice(idx + 2).replace(/^\/+/, '');
    const outputRoot = path.resolve(cwd, before || '.');

    if (!after) {
      return { mode: 'directory', outputDir: outputRoot };
    }

    const extraDir = path.posix.dirname(after);
    const fileTemplate = path.posix.basename(after);
    return {
      mode: 'recursive-template',
      outputRoot,
      extraDir: extraDir === '.' ? '' : extraDir,
      fileTemplate
    };
  }

  if (normalized.includes('*')) {
    const dirPart = path.posix.dirname(normalized);
    const fileTemplate = path.posix.basename(normalized);
    return {
      mode: 'flat-template',
      outputDir: path.resolve(cwd, dirPart),
      fileTemplate
    };
  }

  const resolved = path.resolve(cwd, outputOption);

  if (outputOption.endsWith('/') || outputOption.endsWith('\\')) {
    return { mode: 'directory', outputDir: resolved };
  }

  try {
    if (fs.statSync(resolved).isDirectory()) {
      return { mode: 'directory', outputDir: resolved };
    }
  } catch (e) {
    // Does not exist yet; determine by extension
  }

  const ext = path.extname(resolved).toLowerCase();
  const isSingleFileExt = isRepack
    ? (ext === '.dxt' || ext === '.gtt')
    : ext === '.png';

  if (isSingleFileExt) {
    return { mode: 'single-file', outputFile: resolved };
  }

  return { mode: 'directory', outputDir: resolved };
}

function getSafeRelativeDir(inputDir, cwd, baseDir) {
  const fromCwd = path.relative(cwd, inputDir);
  if (!fromCwd.startsWith('..') && !path.isAbsolute(fromCwd)) {
    return fromCwd;
  }

  const fromBase = path.relative(baseDir, inputDir);
  if (!fromBase.startsWith('..') && !path.isAbsolute(fromBase)) {
    return fromBase;
  }

  return '';
}

function resolveOutputPath(inputEntry, outputSpec, options, cwd, textureIndex) {
  const preserveCase = Boolean(options.preserveCase);
  const inputDir = path.dirname(inputEntry.filePath);
  const inputExt = path.extname(inputEntry.filePath);
  const stem = path.basename(inputEntry.filePath, inputExt);
  const hasIndex = textureIndex !== null && textureIndex !== undefined;
  const effectiveStem = hasIndex ? `${stem}_${textureIndex}` : stem;

  const defaultFileName = preserveCase
    ? effectiveStem + formatPngExtension(inputExt, true)
    : effectiveStem.toLowerCase() + '.png';

  switch (outputSpec.mode) {
    case 'adjacent':
      return path.join(inputDir, defaultFileName);

    case 'single-file': {
      const dir = path.dirname(outputSpec.outputFile);
      if (hasIndex) {
        const ext = path.extname(outputSpec.outputFile);
        const baseStem = path.basename(outputSpec.outputFile, ext);
        const rawName = `${baseStem}_${textureIndex}${ext}`;
        return path.join(dir, preserveCase ? rawName : rawName.toLowerCase());
      }
      const base = path.basename(outputSpec.outputFile);
      return path.join(dir, preserveCase ? base : base.toLowerCase());
    }

    case 'directory': {
      const relDir = getSafeRelativeDir(inputDir, cwd, inputEntry.baseDir);
      return path.join(outputSpec.outputDir, relDir, defaultFileName);
    }

    case 'recursive-template': {
      const relDir = getSafeRelativeDir(inputDir, cwd, inputEntry.baseDir);
      const rawName = outputSpec.fileTemplate.replace(/\*/g, effectiveStem);
      const fileName = preserveCase ? rawName : rawName.toLowerCase();
      return path.join(outputSpec.outputRoot, relDir, outputSpec.extraDir, fileName);
    }

    case 'flat-template': {
      const rawName = outputSpec.fileTemplate.replace(/\*/g, effectiveStem);
      const fileName = preserveCase ? rawName : rawName.toLowerCase();
      return path.join(outputSpec.outputDir, fileName);
    }

    default:
      throw new Error(`Unsupported output mode: ${outputSpec.mode}`);
  }
}

function resolveRepackOutputPath(inputEntry, outputSpec, options, cwd) {
  const preserveCase = Boolean(options.preserveCase);
  const inputDir = path.dirname(inputEntry.filePath);
  const inputExt = path.extname(inputEntry.filePath);
  const stem = path.basename(inputEntry.filePath, inputExt);

  const defaultFileName = preserveCase
    ? stem + inputExt
    : (stem + inputExt).toLowerCase();

  switch (outputSpec.mode) {
    case 'single-file': {
      const dir = path.dirname(outputSpec.outputFile);
      const base = path.basename(outputSpec.outputFile);
      return path.join(dir, preserveCase ? base : base.toLowerCase());
    }

    case 'directory': {
      const relDir = getSafeRelativeDir(inputDir, cwd, inputEntry.baseDir);
      return path.join(outputSpec.outputDir, relDir, defaultFileName);
    }

    case 'recursive-template': {
      const relDir = getSafeRelativeDir(inputDir, cwd, inputEntry.baseDir);
      const rawName = outputSpec.fileTemplate.replace(/\*/g, stem);
      const fileName = preserveCase ? rawName : rawName.toLowerCase();
      return path.join(outputSpec.outputRoot, relDir, outputSpec.extraDir, fileName);
    }

    case 'flat-template': {
      const rawName = outputSpec.fileTemplate.replace(/\*/g, stem);
      const fileName = preserveCase ? rawName : rawName.toLowerCase();
      return path.join(outputSpec.outputDir, fileName);
    }

    default:
      throw new Error(`Unsupported output mode: ${outputSpec.mode}`);
  }
}

function createPngLookup(pngRootDir) {
  const dirCache = new Map();
  let rootIsFlat = null;

  function loadDir(dirPath) {
    if (dirCache.has(dirPath)) {
      return dirCache.get(dirPath);
    }

    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (e) {
      dirCache.set(dirPath, null);
      return null;
    }

    const fileMap = new Map();
    let hasSubdirs = false;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        hasSubdirs = true;
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.png') && !fileMap.has(lower)) {
          fileMap.set(lower, path.join(dirPath, entry.name));
        }
      }
    }

    const record = { fileMap, hasSubdirs };
    dirCache.set(dirPath, record);
    return record;
  }

  function isRootFlat() {
    if (rootIsFlat === null) {
      const rootRecord = loadDir(pngRootDir);
      rootIsFlat = Boolean(rootRecord && !rootRecord.hasSubdirs);
    }
    return rootIsFlat;
  }

  function resolveDirCaseInsensitive(relDir) {
    const exact = relDir ? path.join(pngRootDir, relDir) : pngRootDir;
    const exactRecord = loadDir(exact);
    if (exactRecord) return exactRecord;
    if (!relDir) return null;

    const parts = relDir.split(/[\\/]+/).filter(Boolean);
    let current = pngRootDir;

    for (const part of parts) {
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch (e) {
        return null;
      }
      const lowerPart = part.toLowerCase();
      const match = entries.find(e => e.isDirectory() && e.name.toLowerCase() === lowerPart);
      if (!match) return null;
      current = path.join(current, match.name);
    }

    return loadDir(current);
  }

  return function findPng(relDir, expectedStem) {
    const targetKey = expectedStem.toLowerCase() + '.png';
    const record = resolveDirCaseInsensitive(relDir);

    if (record && record.fileMap.has(targetKey)) {
      return record.fileMap.get(targetKey);
    }

    if (!record && relDir && isRootFlat()) {
      const rootRecord = loadDir(pngRootDir);
      if (rootRecord && rootRecord.fileMap.has(targetKey)) {
        return rootRecord.fileMap.get(targetKey);
      }
    }

    return null;
  };
}

async function runRepackMode(files, options, cwd, threadCount, quality) {
  let minFormat = null;
  let maxFormat = null;
  try {
    const bounds = validateFormatBounds(options.minFormat, options.maxFormat);
    minFormat = bounds.minFormat;
    maxFormat = bounds.maxFormat;
  } catch (err) {
    console.error('Error: ' + err.message);
    process.exitCode = 1;
    return;
  }

  if (!options.output) {
    console.error('Error: --repack requires an output path (-o) so original files are not overwritten.');
    console.error('Example: npx ko-dxt-to-png "./**/*.{dxt,gtt}" --repack output_4x -o output_dxt');
    process.exitCode = 1;
    return;
  }

  const repackSource = path.resolve(cwd, options.repack);
  let repackStat;
  try {
    repackStat = fs.statSync(repackSource);
  } catch (e) {
    console.error(`Error: Repack PNG source not found: ${options.repack}`);
    process.exitCode = 1;
    return;
  }

  const isSinglePng = repackStat.isFile();
  if (isSinglePng) {
    if (files.length > 1) {
      console.error(`Error: Cannot use a single PNG file "${options.repack}" with ${files.length} reference files. Pass a PNG directory instead.`);
      process.exitCode = 1;
      return;
    }
    if (isGttFile(files[0].filePath)) {
      console.error(`Error: Cannot repack .gtt file "${files[0].filePath}" from a single PNG file. Pass a directory containing <name>_0.png .. <name>_N.png.`);
      process.exitCode = 1;
      return;
    }
  } else if (!repackStat.isDirectory()) {
    console.error(`Error: Invalid repack source: ${options.repack}`);
    process.exitCode = 1;
    return;
  }

  const outputSpec = classifyOutput(options.output, cwd, true);
  if (outputSpec.mode === 'single-file' && files.length > 1) {
    console.error(`Error: Cannot write ${files.length} files to a single output file "${options.output}".`);
    console.error('Use an output directory (-o output_dxt), flat wildcard (-o "output_dxt/*.dxt"), or recursive wildcard (-o "output_dxt/**/*.dxt").');
    process.exitCode = 1;
    return;
  }

  const findPng = isSinglePng ? null : createPngLookup(repackSource);
  const reservedOutputs = new Set();
  const tasks = [];
  let converted = 0;
  let skipped = 0;
  let failed = 0;
  let completedFiles = 0;
  const total = files.length;

  const formatProgress = () => (total > 1 ? `${Math.floor((completedFiles / total) * 100)}% | ` : '');

  for (let idx = 0; idx < total; idx++) {
    const entry = files[idx];
    const outputPath = resolveRepackOutputPath(entry, outputSpec, options, cwd);
    const outKey = normalizeOutputKey(outputPath);

    if (!options.force && (fs.existsSync(outputPath) || reservedOutputs.has(outKey))) {
      completedFiles++;
      console.warn(`${formatProgress()}Warning: output file already exists, skipping: ${outputPath}`);
      skipped++;
      continue;
    }

    const inputDir = path.dirname(entry.filePath);
    const inputExt = path.extname(entry.filePath);
    const stem = path.basename(entry.filePath, inputExt);
    const relDir = getSafeRelativeDir(inputDir, cwd, entry.baseDir);

    if (isGttFile(entry.filePath)) {
      let gttRef;
      try {
        gttRef = inspectGttReference(entry.filePath);
      } catch (err) {
        completedFiles++;
        failed++;
        console.error(`${formatProgress()}Error inspecting ${entry.filePath}: ${err.message || err}`);
        continue;
      }

      const pngPaths = [];
      const missingIndices = [];
      for (let k = 0; k < gttRef.blocks.length; k++) {
        const matchedPng = findPng(relDir, `${stem}_${k}`);
        if (matchedPng) {
          pngPaths.push(matchedPng);
        } else {
          missingIndices.push(k);
        }
      }

      if (missingIndices.length > 0) {
        const foundCount = gttRef.blocks.length - missingIndices.length;
        completedFiles++;
        console.warn(`${formatProgress()}Warning: missing PNG(s) for ${entry.filePath} (${foundCount}/${gttRef.blocks.length} found, missing indices: ${missingIndices.join(', ')}), skipping`);
        skipped++;
        continue;
      }

      reservedOutputs.add(outKey);
      tasks.push({
        type: 'repack-gtt',
        referencePath: entry.filePath,
        pngPaths,
        outputPath,
        force: Boolean(options.force),
        minFormat,
        maxFormat,
        quality
      });
      continue;
    }

    const pngPath = isSinglePng ? repackSource : findPng(relDir, stem);
    if (!pngPath) {
      completedFiles++;
      console.warn(`${formatProgress()}Warning: matching PNG not found for ${entry.filePath}, skipping`);
      skipped++;
      continue;
    }

    reservedOutputs.add(outKey);
    tasks.push({
      type: 'repack-dxt',
      referencePath: entry.filePath,
      pngPath,
      outputPath,
      force: Boolean(options.force),
      minFormat,
      maxFormat,
      quality
    });
  }

  await runTasksWithPool(tasks, threadCount, (task, outcome) => {
    completedFiles++;
    const progress = formatProgress();
    if (outcome.ok) {
      for (const result of outcome.results) {
        converted++;
        console.log(`${progress}${JSON.stringify(result)}`);
      }
    } else {
      failed++;
      console.error(`${progress}Error repacking ${task.referencePath}: ${outcome.error}`);
    }
  });

  if (total > 1) {
    console.log(`Done: ${converted} repacked, ${skipped} skipped, ${failed} failed (total ${total}).`);
  }

  if (failed > 0) {
    process.exitCode = 1;
  }
}

async function runCli(argv = process.argv, cwd = process.cwd()) {
  const program = new Command();

  program
    .name('ko-dxt-to-png')
    .description('Knight Online texture (.dxt, .gtt) to PNG converter and repacker')
    .argument('[files...]', 'input .dxt/.gtt file(s), glob pattern(s), or @listfile')
    .option('-o, --output <path>', 'output file, directory, or wildcard pattern (e.g. test.png, output, output/**/*.test.png, output/*.png)')
    .option(
      '--from-file <path>',
      'read input file paths or glob patterns from a text file (one per line, "-" for stdin; repeatable)',
      (value, previous) => previous.concat([value]),
      []
    )
    .option('--repack <pngPath>', 'repack reference .dxt/.gtt files using PNGs from a directory or single PNG file')
    .option('--min-format <format>', `minimum target texture format when repacking (${FORMAT_ORDER.join(', ')})`)
    .option('--max-format <format>', `maximum target texture format when repacking (${FORMAT_ORDER.join(', ')})`)
    .option('-q, --quality <level>', `DXT compression quality when repacking (${QUALITY_LEVELS.join(', ')})`, DEFAULT_QUALITY)
    .option('-t, --thread <count>', 'number of worker threads (positive integer or "auto")', String(DEFAULT_THREADS))
    .option('-I, --preserve-case', 'preserve original filename/extension case (disables default lowercase)', false)
    .option('-f, --force', 'overwrite existing output files', false)
    .version(pkg.version)
    .addHelpText('after', '\n' + EXAMPLES_TEXT);

  program.parse(argv);

  const options = program.opts();
  const positionalArgs = program.args;
  const fromFiles = options.fromFile || [];

  if (!positionalArgs.length && !fromFiles.length) {
    console.error('Error: Please specify which file(s) or glob pattern(s) you want to convert.\n');
    console.error(EXAMPLES_TEXT);
    console.error('\nRun "npx ko-dxt-to-png --help" for more information.');
    process.exitCode = 1;
    return;
  }

  let threadCount;
  let quality;
  try {
    threadCount = parseThreadCount(options.thread);
    quality = normalizeQuality(options.quality);
  } catch (err) {
    console.error('Error: ' + err.message);
    process.exitCode = 1;
    return;
  }

  if ((options.minFormat || options.maxFormat) && !options.repack) {
    console.error('Error: --min-format and --max-format can only be used together with --repack.');
    process.exitCode = 1;
    return;
  }

  const { patterns: inputPatterns, errors: listErrors } = expandInputArguments(positionalArgs, fromFiles, cwd);

  if (listErrors.length > 0) {
    for (const err of listErrors) {
      console.error('Error: ' + err);
    }
    process.exitCode = 1;
    return;
  }

  if (inputPatterns.length === 0) {
    console.error('Error: No input files or patterns found in file list(s).');
    process.exitCode = 1;
    return;
  }

  const { files, errors } = resolveInputs(inputPatterns, cwd);

  if (errors.length > 0) {
    for (const err of errors) {
      console.error('Error: ' + err);
    }
    process.exitCode = 1;
    return;
  }

  if (files.length === 0) {
    console.error('Error: No matching files found for: ' + inputPatterns.join(', '));
    process.exitCode = 1;
    return;
  }

  if (options.repack) {
    await runRepackMode(files, options, cwd, threadCount, quality);
    return;
  }

  const outputSpec = classifyOutput(options.output, cwd);

  if (outputSpec.mode === 'single-file' && files.length > 1) {
    console.error(`Error: Cannot write ${files.length} files to a single output file "${options.output}".`);
    console.error('Use an output directory (-o output), flat wildcard (-o "output/*.png"), or recursive wildcard (-o "output/**/*.png").');
    process.exitCode = 1;
    return;
  }

  const reservedOutputs = new Set();
  const tasks = [];
  let converted = 0;
  let skipped = 0;
  let failed = 0;
  let completedFiles = 0;
  const total = files.length;

  const formatProgress = () => (total > 1 ? `${Math.floor((completedFiles / total) * 100)}% | ` : '');

  for (let idx = 0; idx < total; idx++) {
    const entry = files[idx];

    if (isGttFile(entry.filePath)) {
      let gttRef;
      try {
        gttRef = inspectGttReference(entry.filePath);
      } catch (err) {
        completedFiles++;
        failed++;
        console.error(`${formatProgress()}Error reading ${entry.filePath}: ${err.message || err}`);
        continue;
      }

      const itemsToConvert = [];
      for (const block of gttRef.blocks) {
        const outputPath = resolveOutputPath(entry, outputSpec, options, cwd, block.index);
        const outKey = normalizeOutputKey(outputPath);

        if (!options.force && (fs.existsSync(outputPath) || reservedOutputs.has(outKey))) {
          console.warn(`${formatProgress()}Warning: output file already exists, skipping: ${outputPath}`);
          skipped++;
          continue;
        }

        reservedOutputs.add(outKey);
        itemsToConvert.push({ index: block.index, outputPath });
      }

      if (itemsToConvert.length === 0) {
        completedFiles++;
        continue;
      }

      tasks.push({
        type: 'gtt-to-png',
        inputPath: entry.filePath,
        items: itemsToConvert,
        force: Boolean(options.force)
      });
      continue;
    }

    const outputPath = resolveOutputPath(entry, outputSpec, options, cwd);
    const outKey = normalizeOutputKey(outputPath);

    if (!options.force && (fs.existsSync(outputPath) || reservedOutputs.has(outKey))) {
      completedFiles++;
      console.warn(`${formatProgress()}Warning: output file already exists, skipping: ${outputPath}`);
      skipped++;
      continue;
    }

    reservedOutputs.add(outKey);
    tasks.push({
      type: 'dxt-to-png',
      inputPath: entry.filePath,
      outputPath,
      force: Boolean(options.force)
    });
  }

  await runTasksWithPool(tasks, threadCount, (task, outcome) => {
    completedFiles++;
    const progress = formatProgress();
    if (outcome.ok) {
      for (const result of outcome.results) {
        converted++;
        console.log(`${progress}${JSON.stringify(result)}`);
      }
    } else {
      failed++;
      console.error(`${progress}Error converting ${task.inputPath}: ${outcome.error}`);
    }
  });

  const totalOutputs = converted + skipped + failed;
  if (total > 1 || totalOutputs > 1) {
    console.log(`Done: ${converted} converted, ${skipped} skipped, ${failed} failed (total ${totalOutputs}).`);
  }

  if (failed > 0) {
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_THREADS,
  EXAMPLES_TEXT,
  classifyOutput,
  decodeTextBuffer,
  expandGlob,
  expandInputArguments,
  formatPngExtension,
  globToRegExp,
  isGttFile,
  parseListFileContent,
  parseThreadCount,
  readPatternsFromListFile,
  resolveInputs,
  resolveOutputPath,
  resolveRepackOutputPath,
  runCli,
  splitGlobPattern
};
