const { Command } = require('commander');
const dxtToPNG = require('./index.cjs');
const path = require('path');
const fs = require('fs');
const pkg = require('../package.json');

const EXAMPLES_TEXT = [
  'Examples:',
  '  npx ko-dxt-to-png file.dxt',
  '  npx ko-dxt-to-png file.dxt -o test.png',
  '  npx ko-dxt-to-png "./**/*.dxt"',
  '  npx ko-dxt-to-png "./**/*.dxt" -o output',
  '  npx ko-dxt-to-png "./**/*.dxt" -o "output/**/*.test.png"',
  '  npx ko-dxt-to-png "./**/*.dxt" -o "output/*.png"',
  '  npx ko-dxt-to-png "./**/*.dxt" -o output -I'
].join('\n');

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

function classifyOutput(outputOption, cwd) {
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

  if (path.extname(resolved).toLowerCase() === '.png') {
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

function resolveOutputPath(inputEntry, outputSpec, options, cwd) {
  const preserveCase = Boolean(options.preserveCase);
  const inputDir = path.dirname(inputEntry.filePath);
  const inputExt = path.extname(inputEntry.filePath);
  const stem = path.basename(inputEntry.filePath, inputExt);

  const defaultFileName = preserveCase
    ? stem + formatPngExtension(inputExt, true)
    : stem.toLowerCase() + '.png';

  switch (outputSpec.mode) {
    case 'adjacent':
      return path.join(inputDir, defaultFileName);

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

async function runCli(argv = process.argv, cwd = process.cwd()) {
  const program = new Command();

  program
    .name('ko-dxt-to-png')
    .description('Knight Online texture (.dxt) to PNG converter')
    .argument('[files...]', 'input .dxt file(s) or glob pattern(s)')
    .option('-o, --output <path>', 'output file, directory, or wildcard pattern (e.g. test.png, output, output/**/*.test.png, output/*.png)')
    .option('-I, --preserve-case', 'preserve original filename/extension case (disables default lowercase)', false)
    .option('-f, --force', 'overwrite existing output files', false)
    .version(pkg.version)
    .addHelpText('after', '\n' + EXAMPLES_TEXT);

  program.parse(argv);

  const options = program.opts();
  const inputPatterns = program.args;

  if (!inputPatterns.length) {
    console.error('Error: Please specify which file(s) or glob pattern(s) you want to convert.\n');
    console.error(EXAMPLES_TEXT);
    console.error('\nRun "npx ko-dxt-to-png --help" for more information.');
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

  const outputSpec = classifyOutput(options.output, cwd);

  if (outputSpec.mode === 'single-file' && files.length > 1) {
    console.error(`Error: Cannot write ${files.length} files to a single output file "${options.output}".`);
    console.error('Use an output directory (-o output), flat wildcard (-o "output/*.png"), or recursive wildcard (-o "output/**/*.png").');
    process.exitCode = 1;
    return;
  }

  let converted = 0;
  let skipped = 0;
  let failed = 0;
  const total = files.length;

  for (let idx = 0; idx < total; idx++) {
    const entry = files[idx];
    const outputPath = resolveOutputPath(entry, outputSpec, options, cwd);
    const progress = total > 1 ? `${Math.floor(((idx + 1) / total) * 100)}% | ` : '';

    const exists = fs.existsSync(outputPath);
    if (exists && !options.force) {
      console.warn(`${progress}Warning: output file already exists, skipping: ${outputPath}`);
      skipped++;
      continue;
    }

    try {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      if (exists && options.force) {
        fs.unlinkSync(outputPath);
      }

      const result = await dxtToPNG(entry.filePath, outputPath);
      converted++;
      console.log(`${progress}${JSON.stringify(result)}`);
    } catch (err) {
      failed++;
      console.error(`${progress}Error converting ${entry.filePath}: ${err.message || err}`);
    }
  }

  if (total > 1) {
    console.log(`Done: ${converted} converted, ${skipped} skipped, ${failed} failed (total ${total}).`);
  }

  if (failed > 0) {
    process.exitCode = 1;
  }
}

module.exports = {
  EXAMPLES_TEXT,
  classifyOutput,
  expandGlob,
  formatPngExtension,
  globToRegExp,
  resolveInputs,
  resolveOutputPath,
  runCli,
  splitGlobPattern
};
