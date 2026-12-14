const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BIN_PATH = path.resolve(__dirname, '..', 'src', 'bin.js');
const SAMPLE_DXT_1 = path.resolve(__dirname, 'x8r8g8b8.dxt');
const SAMPLE_DXT_2 = path.resolve(__dirname, 'dxt1.dxt');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function runBin(args, cwd) {
  return spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    encoding: 'utf8'
  });
}

function assertValidPng(filePath) {
  assert.ok(fs.existsSync(filePath), `Expected PNG to exist: ${filePath}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 8, `Expected non-empty PNG: ${filePath}`);
  assert.ok(buf.subarray(0, 8).equals(PNG_SIGNATURE), `Invalid PNG signature: ${filePath}`);
}

function assertExactEntryName(dirPath, expectedName) {
  const entries = fs.readdirSync(dirPath);
  assert.ok(
    entries.includes(expectedName),
    `Expected exact entry "${expectedName}" in ${dirPath}, found: [${entries.join(', ')}]`
  );
}

function copyFixture(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function runAllTests() {
  // 1. Convert all fixture textures in test/ to test/results
  {
    const resultsDir = path.join(__dirname, 'results');
    const fixtureFiles = fs.readdirSync(__dirname).filter(f => f.toLowerCase().endsWith('.dxt'));

    const res = runBin(['./*.dxt', '-o', 'results', '-f'], __dirname);
    assert.strictEqual(res.status, 0, `Fixture conversion failed:\n${res.stdout}\n${res.stderr}`);

    for (const fixture of fixtureFiles) {
      const expectedPng = path.join(resultsDir, path.basename(fixture, path.extname(fixture)).toLowerCase() + '.png');
      assertValidPng(expectedPng);
    }
    console.log(`PASS: All ${fixtureFiles.length} texture fixtures converted successfully`);
  }

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-dxt-to-png-test-'));

  try {
    // 2. No arguments -> error asking which files + examples
    {
      const res = runBin([], tmpBase);
      assert.notStrictEqual(res.status, 0, 'Expected non-zero exit code when called with no arguments');
      assert.match(res.stderr, /specify which file/i, 'Expected prompt asking which files to convert');
      assert.match(res.stderr, /Examples:/i, 'Expected usage examples in output');
      assert.match(res.stderr, /output\/\*\*\/\*\.test\.png/, 'Expected recursive template example');
      console.log('PASS: No arguments prints error and examples');
    }

    // 3. Single file -> adjacent <name>.png (lowercase by default)
    {
      const dir = path.join(tmpBase, 'single-default');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'Dosya.DXT'));

      const res = runBin(['Dosya.DXT'], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      assertExactEntryName(dir, 'dosya.png');
      assertValidPng(path.join(dir, 'dosya.png'));
      console.log('PASS: Single file creates lowercase adjacent .png');
    }

    // 4. Single file with -o test.png
    {
      const dir = path.join(tmpBase, 'single-output');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'dosya.dxt'));

      const res = runBin(['dosya.dxt', '-o', 'test.png'], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      assertExactEntryName(dir, 'test.png');
      assertValidPng(path.join(dir, 'test.png'));
      assert.ok(!fs.existsSync(path.join(dir, 'dosya.png')), 'Should not create default dosya.png');
      console.log('PASS: Single file with -o test.png creates test.png');
    }

    // 5. Glob ./**/*.dxt without -o -> adjacent <name>.png next to each file
    {
      const dir = path.join(tmpBase, 'glob-adjacent');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'RootFile.DXT'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'SubA', 'NestedFile.dxt'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'SubA', 'Deep', 'ItemIcon.DXT'));

      const res = runBin(['./**/*.dxt'], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      assertExactEntryName(dir, 'rootfile.png');
      assertExactEntryName(path.join(dir, 'SubA'), 'nestedfile.png');
      assertExactEntryName(path.join(dir, 'SubA', 'Deep'), 'itemicon.png');
      assertValidPng(path.join(dir, 'SubA', 'Deep', 'itemicon.png'));
      console.log('PASS: Glob ./**/*.dxt creates adjacent lowercase .png files');
    }

    // 6. Glob ./**/*.dxt -o output -> preserves original dirs, lowercases filenames
    {
      const dir = path.join(tmpBase, 'glob-output-dir');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'RootFile.DXT'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'SubDir', 'TestFile.DXT'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'SubDir', 'Inner', 'MixedCase.dxt'));

      const res = runBin(['./**/*.dxt', '-o', 'output'], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      assertExactEntryName(path.join(dir, 'output'), 'rootfile.png');
      assertExactEntryName(path.join(dir, 'output'), 'SubDir');
      assertExactEntryName(path.join(dir, 'output', 'SubDir'), 'testfile.png');
      assertExactEntryName(path.join(dir, 'output', 'SubDir', 'Inner'), 'mixedcase.png');
      assertValidPng(path.join(dir, 'output', 'SubDir', 'testfile.png'));
      console.log('PASS: Glob ./**/*.dxt -o output preserves folder structure with lowercase filenames');
    }

    // 7. Glob ./**/*.dxt -o output/**/*.test.png -> preserves dirs with custom filename/extension template
    {
      const dir = path.join(tmpBase, 'glob-recursive-template');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'Root.DXT'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'UI', 'Icons', 'Sword.DXT'));

      const res = runBin(['./**/*.dxt', '-o', 'output/**/*.test.png'], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      assertExactEntryName(path.join(dir, 'output'), 'root.test.png');
      assertExactEntryName(path.join(dir, 'output', 'UI', 'Icons'), 'sword.test.png');
      assertValidPng(path.join(dir, 'output', 'UI', 'Icons', 'sword.test.png'));
      console.log('PASS: Glob ./**/*.dxt -o output/**/*.test.png preserves dirs with template');
    }

    // 8. Glob ./**/*.dxt -o output/*.png -> flattens paths, warns & skips duplicates/existing without overwriting
    {
      const dir = path.join(tmpBase, 'glob-flat-template');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'A', 'SameName.DXT'));
      copyFixture(SAMPLE_DXT_2, path.join(dir, 'B', 'SameName.dxt'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'C', 'Unique.DXT'));

      // Pre-create an existing file to ensure it is NOT overwritten
      const preExistingPath = path.join(dir, 'output', 'unique.png');
      fs.mkdirSync(path.dirname(preExistingPath), { recursive: true });
      const sentinel = Buffer.from('KEEP_EXISTING_CONTENT');
      fs.writeFileSync(preExistingPath, sentinel);

      const res = runBin(['./**/*.dxt', '-o', 'output/*.png'], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      assert.match(res.stderr, /already exists, skipping/i, 'Expected warning for existing/duplicate files');

      // Output directory must be flat (no A, B, C subdirs)
      const outEntries = fs.readdirSync(path.join(dir, 'output')).sort();
      assert.deepStrictEqual(outEntries, ['samename.png', 'unique.png']);

      // Pre-existing file must be untouched
      assert.ok(fs.readFileSync(preExistingPath).equals(sentinel), 'Pre-existing file should not be overwritten');

      // First file (A/SameName.DXT -> x8r8g8b8) should win over B/SameName.dxt (dxt1)
      const firstConverted = fs.readFileSync(path.join(dir, 'output', 'samename.png'));
      assertValidPng(path.join(dir, 'output', 'samename.png'));

      // Verify converting SAMPLE_DXT_2 produces a different size/content so we know A wasn't overwritten by B
      const checkDir = path.join(tmpBase, 'check-dxt2');
      copyFixture(SAMPLE_DXT_2, path.join(checkDir, 'check.dxt'));
      runBin(['check.dxt'], checkDir);
      const secondConverted = fs.readFileSync(path.join(checkDir, 'check.png'));
      assert.ok(!firstConverted.equals(secondConverted), 'Duplicate flat filename must not overwrite first file');

      console.log('PASS: Glob ./**/*.dxt -o output/*.png flattens paths and warns without overwriting');
    }

    // 9. Preserve case with -I flag
    {
      const dir = path.join(tmpBase, 'preserve-case');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'SubDir', 'TestFile.DXT'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'SubDir', 'CamelCase.dxt'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'SubDir', 'TitleExt.Dxt'));

      const res = runBin(['./**/*.dxt', '-o', 'output', '-I'], dir);
      assert.strictEqual(res.status, 0, res.stderr);

      const outSub = path.join(dir, 'output', 'SubDir');
      assertExactEntryName(outSub, 'TestFile.PNG');
      assertExactEntryName(outSub, 'CamelCase.png');
      assertExactEntryName(outSub, 'TitleExt.Png');
      assertValidPng(path.join(outSub, 'TestFile.PNG'));
      console.log('PASS: -I preserves original filename and extension casing');
    }

    // 10. Existing file warning + skip in single-file mode, and -f / --force overwrites
    {
      const dir = path.join(tmpBase, 'force-overwrite');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'TestFile.DXT'));

      const sentinelPath = path.join(dir, 'testfile.png');
      const sentinel = Buffer.from('DO_NOT_OVERWRITE');
      fs.writeFileSync(sentinelPath, sentinel);

      // Without -f -> warns and skips
      const skipRes = runBin(['TestFile.DXT'], dir);
      assert.strictEqual(skipRes.status, 0, skipRes.stderr);
      assert.match(skipRes.stderr, /already exists, skipping/i);
      assert.ok(fs.readFileSync(sentinelPath).equals(sentinel), 'Should not overwrite without -f');

      // With -f and -I -> overwrites and updates exact casing
      const forceRes = runBin(['TestFile.DXT', '-I', '-f'], dir);
      assert.strictEqual(forceRes.status, 0, forceRes.stderr);
      assertExactEntryName(dir, 'TestFile.PNG');
      assertValidPng(path.join(dir, 'TestFile.PNG'));
      console.log('PASS: Existing file warns/skips by default and -f overwrites');
    }

    // 11. Multiple files with single output file (-o test.png) -> errors cleanly
    {
      const dir = path.join(tmpBase, 'multi-to-single-error');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'a.dxt'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'b.dxt'));

      const res = runBin(['./**/*.dxt', '-o', 'test.png'], dir);
      assert.notStrictEqual(res.status, 0, 'Expected error when mapping multiple files to single output file');
      assert.match(res.stderr, /single output file/i);
      console.log('PASS: Multiple inputs to single -o test.png reports clear error');
    }

    // 12. Shell-expanded multiple positional file arguments
    {
      const dir = path.join(tmpBase, 'shell-expanded');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'DirA', 'One.DXT'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'DirB', 'Two.DXT'));

      const res = runBin(['DirA/One.DXT', 'DirB/Two.DXT', '-o', 'output'], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      assertExactEntryName(path.join(dir, 'output', 'DirA'), 'one.png');
      assertExactEntryName(path.join(dir, 'output', 'DirB'), 'two.png');
      console.log('PASS: Multiple shell-expanded positional arguments work cleanly');
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

try {
  runAllTests();
  console.log('\nALL TESTS PASSED!');
} catch (err) {
  console.error('TEST FAILED!');
  console.error(err);
  process.exitCode = 1;
}
