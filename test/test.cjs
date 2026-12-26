const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PNG } = require('pngjs');
const dxtToPng = require('../src/index.cjs');

const BIN_PATH = path.resolve(__dirname, '..', 'src', 'bin.js');
const SAMPLE_DXT_1 = path.resolve(__dirname, 'x8r8g8b8.dxt');
const SAMPLE_DXT_2 = path.resolve(__dirname, 'dxt1.dxt');
const SAMPLE_GTT = path.resolve(__dirname, '04el_ground_01_0.gtt');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function runBin(args, cwd) {
  return spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    encoding: 'utf8'
  });
}

function assertValidPng(filePath, expectedWidth, expectedHeight) {
  assert.ok(fs.existsSync(filePath), `Expected PNG to exist: ${filePath}`);
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 24, `Expected non-empty PNG: ${filePath}`);
  assert.ok(buf.subarray(0, 8).equals(PNG_SIGNATURE), `Invalid PNG signature: ${filePath}`);
  if (expectedWidth !== undefined) {
    assert.strictEqual(buf.readUInt32BE(16), expectedWidth, `Unexpected PNG width for ${filePath}`);
  }
  if (expectedHeight !== undefined) {
    assert.strictEqual(buf.readUInt32BE(20), expectedHeight, `Unexpected PNG height for ${filePath}`);
  }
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

function collectStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

function assertValidPngBuffer(buf, expectedWidth, expectedHeight) {
  assert.ok(Buffer.isBuffer(buf), 'Expected PNG Buffer');
  assert.ok(buf.length > 24, 'Expected non-empty PNG Buffer');
  assert.ok(buf.subarray(0, 8).equals(PNG_SIGNATURE), 'Invalid PNG signature in Buffer');
  if (expectedWidth !== undefined) {
    assert.strictEqual(buf.readUInt32BE(16), expectedWidth);
  }
  if (expectedHeight !== undefined) {
    assert.strictEqual(buf.readUInt32BE(20), expectedHeight);
  }
}

async function runAllTests() {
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

    // 13. GTT file -> writes all 8 textures (including duplicate blocks 4..7) to hd/dtex/<name>_<index>.png
    {
      const dir = path.join(tmpBase, 'gtt-directory');
      copyFixture(SAMPLE_GTT, path.join(dir, 'dtex', '04el_ground_01_0.gtt'));

      const res = runBin(['./dtex/**/*.gtt', '-o', 'hd'], dir);
      assert.strictEqual(res.status, 0, res.stderr);

      const outDir = path.join(dir, 'hd', 'dtex');
      for (let k = 0; k < 8; k++) {
        const expectedName = `04el_ground_01_0_${k}.png`;
        assertExactEntryName(outDir, expectedName);
        assertValidPng(path.join(outDir, expectedName), 128, 128);
      }
      // Verify duplicate blocks 4 and 7 were both written and match byte-for-byte
      const png4 = fs.readFileSync(path.join(outDir, '04el_ground_01_0_4.png'));
      const png7 = fs.readFileSync(path.join(outDir, '04el_ground_01_0_7.png'));
      assert.ok(png4.equals(png7), 'Expected duplicate GTT blocks 4 and 7 to both be written');
      // Verify distinct blocks 0 and 1 differ
      const png0 = fs.readFileSync(path.join(outDir, '04el_ground_01_0_0.png'));
      const png1 = fs.readFileSync(path.join(outDir, '04el_ground_01_0_1.png'));
      assert.ok(!png0.equals(png1), 'Expected distinct GTT blocks 0 and 1 to produce different PNGs');
      console.log('PASS: GTT ./dtex/**/*.gtt -o hd writes all 8 128x128 PNGs to hd/dtex/<name>_<index>.png');
    }

    // 14. GTT single file, templates, -I case preservation, and per-index skip
    {
      const dir = path.join(tmpBase, 'gtt-modes');
      copyFixture(SAMPLE_GTT, path.join(dir, 'DTEX', '04El_Ground_01_0.GTT'));

      // Single file -o test.png -> test_0.png .. test_7.png
      const singleRes = runBin(['DTEX/04El_Ground_01_0.GTT', '-o', 'custom.png'], dir);
      assert.strictEqual(singleRes.status, 0, singleRes.stderr);
      for (let k = 0; k < 8; k++) {
        assertExactEntryName(dir, `custom_${k}.png`);
        assertValidPng(path.join(dir, `custom_${k}.png`), 128, 128);
      }

      // Recursive template with -I
      const tplRes = runBin(['./**/*.gtt', '-o', 'out_tpl/**/*.tile.png', '-I'], dir);
      assert.strictEqual(tplRes.status, 0, tplRes.stderr);
      for (let k = 0; k < 8; k++) {
        assertExactEntryName(path.join(dir, 'out_tpl', 'DTEX'), `04El_Ground_01_0_${k}.tile.png`);
      }

      // Directory mode with -I -> preserves .GTT uppercase as .PNG
      const caseRes = runBin(['./**/*.gtt', '-o', 'out_case', '-I'], dir);
      assert.strictEqual(caseRes.status, 0, caseRes.stderr);
      for (let k = 0; k < 8; k++) {
        assertExactEntryName(path.join(dir, 'out_case', 'DTEX'), `04El_Ground_01_0_${k}.PNG`);
      }

      // Flat mode with pre-existing _2.png -> skips _2.png with warning, writes the other 7
      const flatOutDir = path.join(dir, 'out_flat');
      fs.mkdirSync(flatOutDir, { recursive: true });
      const sentinel = Buffer.from('KEEP_INDEX_2');
      const existingIdx2 = path.join(flatOutDir, '04el_ground_01_0_2.png');
      fs.writeFileSync(existingIdx2, sentinel);

      const flatRes = runBin(['./**/*.gtt', '-o', 'out_flat/*.png'], dir);
      assert.strictEqual(flatRes.status, 0, flatRes.stderr);
      assert.match(flatRes.stderr, /already exists, skipping/i);
      assert.ok(fs.readFileSync(existingIdx2).equals(sentinel), 'Existing GTT slice must not be overwritten');
      for (let k = 0; k < 8; k++) {
        if (k === 2) continue;
        assertValidPng(path.join(flatOutDir, `04el_ground_01_0_${k}.png`), 128, 128);
      }
      console.log('PASS: GTT supports -o file, recursive/flat templates, -I case preservation, and per-index skip');
    }

    // 15. GTT dynamic signature scanning (non-8 block count, e.g. 3 blocks) + mixed .{dxt,gtt} glob
    {
      const dir = path.join(tmpBase, 'gtt-dynamic-count');
      const gttBuf = fs.readFileSync(SAMPLE_GTT);
      // Slice exact first 3 blocks (3 * 21856 bytes)
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'three_tiles.gtt'), gttBuf.subarray(0, 3 * 21856));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'single.dxt'));

      const res = runBin(['./**/*.{dxt,gtt}', '-o', 'mixed'], dir);
      assert.strictEqual(res.status, 0, res.stderr);

      const outEntries = fs.readdirSync(path.join(dir, 'mixed')).sort();
      assert.deepStrictEqual(outEntries, [
        'single.png',
        'three_tiles_0.png',
        'three_tiles_1.png',
        'three_tiles_2.png'
      ]);
      for (const name of outEntries) {
        assertValidPng(path.join(dir, 'mixed', name));
      }
      console.log('PASS: GTT scans NTF signatures dynamically (3 blocks) and works with mixed .{dxt,gtt} globs');
    }

    // 16. Full round-trip repack on ALL fixtures (.dxt + .gtt + encrypted + tga)
    {
      const dir = path.join(tmpBase, 'repack-all-fixtures');
      const allFixtures = fs.readdirSync(__dirname)
        .filter(f => f.endsWith('.dxt') || f.endsWith('.gtt'))
        .sort();

      for (const f of allFixtures) {
        copyFixture(path.join(__dirname, f), path.join(dir, 'orig', f));
      }

      // Forward: orig -> png_out
      const fwdRes = runBin(['./orig/**/*.{dxt,gtt}', '-o', 'png_out'], dir);
      assert.strictEqual(fwdRes.status, 0, `Forward export failed:\n${fwdRes.stdout}\n${fwdRes.stderr}`);

      // Reverse (--repack): orig + png_out -> repacked
      const revRes = runBin(['./orig/**/*.{dxt,gtt}', '--repack', 'png_out', '-o', 'repacked'], dir);
      assert.strictEqual(revRes.status, 0, `Repack failed:\n${revRes.stdout}\n${revRes.stderr}`);

      // Verify exact byte lengths on all NTF v3 fixtures and unencrypted v3 on originally v7 fixtures
      const exactSizeFixtures = [
        '04el_ground_01_0.gtt',
        'a1r5g5b5.dxt',
        'a4r4g4b4.dxt',
        'a4r4g4b4_ex_2.dxt',
        'a8r8g8b8.dxt',
        'dxt1.dxt',
        'dxt3.dxt',
        'dxt4.dxt',
        'x8r8g8b8.dxt'
      ];

      for (const f of exactSizeFixtures) {
        const origSize = fs.statSync(path.join(dir, 'orig', f)).size;
        const repackedSize = fs.statSync(path.join(dir, 'repacked', 'orig', f)).size;
        assert.strictEqual(repackedSize, origSize, `Exact NTF v3 byte size mismatch for ${f}`);
      }

      // Verify Korean header name bytes preserved verbatim on a4r4g4b4_ex_2.dxt
      const origRef = dxtToPng.inspectDxtReference(path.join(dir, 'orig', 'a4r4g4b4_ex_2.dxt'));
      const newRef = dxtToPng.inspectDxtReference(path.join(dir, 'repacked', 'orig', 'a4r4g4b4_ex_2.dxt'));
      assert.ok(origRef.nameBytes.equals(newRef.nameBytes), 'Raw header name bytes must be preserved');

      // Verify encrypted v7 fixtures were repacked as unencrypted NTF v3
      for (const encFile of ['encrypted.itemicon_8_9024_00_0.dxt', 'encrypted.re_inventory02.dxt']) {
        const refAfter = dxtToPng.inspectDxtReference(path.join(dir, 'repacked', 'orig', encFile));
        assert.strictEqual(refAfter.version, 3, `${encFile} should be written as plain NTF v3`);
      }

      // Re-decode ALL repacked files back to PNG to verify every single file is readable
      const reDecodeRes = runBin(['./repacked/**/*.{dxt,gtt}', '-o', 'redecoded'], dir);
      assert.strictEqual(reDecodeRes.status, 0, `Re-decode failed:\n${reDecodeRes.stdout}\n${reDecodeRes.stderr}`);
      assertValidPng(path.join(dir, 'redecoded', 'repacked', 'orig', 'tga.png'));
      assertValidPng(path.join(dir, 'redecoded', 'repacked', 'orig', '04el_ground_01_0_7.png'), 128, 128);
      console.log(`PASS: Full round-trip repack verified across all ${allFixtures.length} fixtures (exact NTF v3 sizes)`);
    }

    // 17. Upscaled PNG repack + --min-format dxt3 upgrade (without downgrading higher formats)
    {
      const dir = path.join(tmpBase, 'repack-upscale-minformat');
      copyFixture(path.join(__dirname, 'dxt1.dxt'), path.join(dir, 'tex', 'dxt1.dxt'));
      copyFixture(path.join(__dirname, 'a4r4g4b4.dxt'), path.join(dir, 'tex', 'a4r4g4b4.dxt'));
      copyFixture(SAMPLE_GTT, path.join(dir, 'dtex', '04el_ground_01_0.gtt'));

      // Create synthetic upscaled PNGs (512x512 for dxt1/a4r4g4b4, 256x256 for all 8 gtt tiles)
      function writeSolidPng(dest, width, height, r, g, b, a) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const png = new PNG({ width, height });
        for (let i = 0; i < width * height; i++) {
          png.data[i * 4] = r;
          png.data[i * 4 + 1] = g;
          png.data[i * 4 + 2] = b;
          png.data[i * 4 + 3] = a;
        }
        fs.writeFileSync(dest, PNG.sync.write(png));
      }

      writeSolidPng(path.join(dir, 'output_4x', 'tex', 'dxt1.png'), 512, 512, 200, 100, 50, 180);
      writeSolidPng(path.join(dir, 'output_4x', 'tex', 'a4r4g4b4.png'), 256, 256, 50, 150, 220, 255);
      for (let k = 0; k < 8; k++) {
        writeSolidPng(path.join(dir, 'output_4x', 'dtex', `04el_ground_01_0_${k}.png`), 256, 256, 20 * k, 180, 60, 255);
      }

      const res = runBin(
        ['./**/*.{dxt,gtt}', '--repack', 'output_4x', '-o', 'output_dxt', '--min-format', 'dxt3'],
        dir
      );
      assert.strictEqual(res.status, 0, res.stderr);

      // dxt1.dxt -> upgraded to dxt3 at 512x512
      const dxt1Meta = dxtToPng.inspectDxtReference(path.join(dir, 'output_dxt', 'tex', 'dxt1.dxt'));
      assert.strictEqual(dxt1Meta.format, 'dxt3');
      assert.strictEqual(dxt1Meta.width, 512);
      assert.strictEqual(dxt1Meta.height, 512);

      // a4r4g4b4.dxt -> must NOT be downgraded to dxt3
      const a4Meta = dxtToPng.inspectDxtReference(path.join(dir, 'output_dxt', 'tex', 'a4r4g4b4.dxt'));
      assert.strictEqual(a4Meta.format, 'a4r4g4b4');
      assert.strictEqual(a4Meta.width, 256);
      assert.strictEqual(a4Meta.height, 256);

      // 04el_ground_01_0.gtt -> all 8 blocks upgraded to dxt3 at 256x256
      const gttMeta = dxtToPng.inspectGttReference(path.join(dir, 'output_dxt', 'dtex', '04el_ground_01_0.gtt'));
      assert.strictEqual(gttMeta.blocks.length, 8);
      for (const blk of gttMeta.blocks) {
        assert.strictEqual(blk.format, 'dxt3');
        assert.strictEqual(blk.width, 256);
        assert.strictEqual(blk.height, 256);
      }

      // Re-decode the upscaled GTT to verify all 8 tiles decode as 256x256 PNGs
      const checkRes = runBin(['./output_dxt/dtex/04el_ground_01_0.gtt', '-o', 'verify_png'], dir);
      assert.strictEqual(checkRes.status, 0, checkRes.stderr);
      for (let k = 0; k < 8; k++) {
        assertValidPng(path.join(dir, 'verify_png', 'output_dxt', 'dtex', `04el_ground_01_0_${k}.png`), 256, 256);
      }
      console.log('PASS: Upscaled repack and --min-format dxt3 upgrade work for .dxt and .gtt');
    }

    // 18. Missing PNGs warn & skip + single-file repack + CLI validation errors
    {
      const dir = path.join(tmpBase, 'repack-edge-cases');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'Present.DXT'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'Missing.DXT'));
      copyFixture(SAMPLE_GTT, path.join(dir, 'Partial.GTT'));

      // Export all, then delete Missing.png and Partial_5.png
      runBin(['./**/*.{dxt,gtt}', '-o', 'pngs'], dir);
      fs.unlinkSync(path.join(dir, 'pngs', 'missing.png'));
      fs.unlinkSync(path.join(dir, 'pngs', 'partial_5.png'));

      const res = runBin(['./**/*.{dxt,gtt}', '--repack', 'pngs', '-o', 'out', '-I'], dir);
      assert.strictEqual(res.status, 0, res.stderr);
      assert.match(res.stderr, /matching PNG not found/i);
      assert.match(res.stderr, /missing indices: 5/i);
      assertExactEntryName(path.join(dir, 'out'), 'Present.DXT');
      assert.ok(!fs.existsSync(path.join(dir, 'out', 'Missing.DXT')));
      assert.ok(!fs.existsSync(path.join(dir, 'out', 'Partial.GTT')));

      // Single-file repack with explicit PNG path and explicit output .dxt path
      const singleRes = runBin(['Present.DXT', '--repack', 'pngs/present.png', '-o', 'single_out.dxt'], dir);
      assert.strictEqual(singleRes.status, 0, singleRes.stderr);
      assert.ok(fs.existsSync(path.join(dir, 'single_out.dxt')));

      // Validation errors: --repack without -o, --min-format without --repack, invalid --min-format
      const noOut = runBin(['Present.DXT', '--repack', 'pngs'], dir);
      assert.notStrictEqual(noOut.status, 0);
      assert.match(noOut.stderr, /requires an output path/i);

      const minNoRepack = runBin(['Present.DXT', '--min-format', 'dxt3'], dir);
      assert.notStrictEqual(minNoRepack.status, 0);
      assert.match(minNoRepack.stderr, /only be used together with --repack/i);

      const maxNoRepack = runBin(['Present.DXT', '--max-format', 'dxt5'], dir);
      assert.notStrictEqual(maxNoRepack.status, 0);
      assert.match(maxNoRepack.stderr, /only be used together with --repack/i);

      const badFormat = runBin(['Present.DXT', '--repack', 'pngs', '-o', 'out2', '--min-format', 'dxt2'], dir);
      assert.notStrictEqual(badFormat.status, 0);
      assert.match(badFormat.stderr, /Invalid format/i);

      const badMinDxt4 = runBin(['Present.DXT', '--repack', 'pngs', '-o', 'out2', '--min-format', 'dxt4'], dir);
      assert.notStrictEqual(badMinDxt4.status, 0);
      assert.match(badMinDxt4.stderr, /Invalid format/i);

      const badMaxDxt2 = runBin(['Present.DXT', '--repack', 'pngs', '-o', 'out2', '--max-format', 'dxt2'], dir);
      assert.notStrictEqual(badMaxDxt2.status, 0);
      assert.match(badMaxDxt2.stderr, /Invalid format/i);

      const badMaxDxt4 = runBin(['Present.DXT', '--repack', 'pngs', '-o', 'out2', '--max-format', 'dxt4'], dir);
      assert.notStrictEqual(badMaxDxt4.status, 0);
      assert.match(badMaxDxt4.stderr, /Invalid format/i);

      const invertedBounds = runBin(
        ['Present.DXT', '--repack', 'pngs', '-o', 'out2', '--min-format', 'a8r8g8b8', '--max-format', 'dxt3'],
        dir
      );
      assert.notStrictEqual(invertedBounds.status, 0);
      assert.match(invertedBounds.stderr, /cannot be higher than --max-format/i);

      console.log('PASS: Repack missing-PNG skips, single-file repack, -I casing, and validation errors verified');
    }

    // 19. --max-format dxt5 and combined --min-format dxt3 --max-format dxt5
    {
      const dir = path.join(tmpBase, 'repack-max-format');
      copyFixture(path.join(__dirname, 'dxt1.dxt'), path.join(dir, 'dxt1.dxt'));
      copyFixture(path.join(__dirname, 'dxt3.dxt'), path.join(dir, 'dxt3.dxt'));
      copyFixture(path.join(__dirname, 'a4r4g4b4.dxt'), path.join(dir, 'a4r4g4b4.dxt'));
      copyFixture(path.join(__dirname, 'a8r8g8b8.dxt'), path.join(dir, 'a8r8g8b8.dxt'));

      const fwd = runBin(['./*.dxt', '-o', 'pngs'], dir);
      assert.strictEqual(fwd.status, 0, fwd.stderr);

      // --max-format dxt5 only: dxt1/dxt3 untouched, a4r4g4b4/a8r8g8b8 clamped to dxt5
      const maxRes = runBin(['./*.dxt', '--repack', 'pngs', '-o', 'out_max', '--max-format', 'dxt5'], dir);
      assert.strictEqual(maxRes.status, 0, maxRes.stderr);

      assert.strictEqual(dxtToPng.inspectDxtReference(path.join(dir, 'out_max', 'dxt1.dxt')).format, 'dxt1');
      assert.strictEqual(dxtToPng.inspectDxtReference(path.join(dir, 'out_max', 'dxt3.dxt')).format, 'dxt3');
      assert.strictEqual(dxtToPng.inspectDxtReference(path.join(dir, 'out_max', 'a4r4g4b4.dxt')).format, 'dxt5');
      assert.strictEqual(dxtToPng.inspectDxtReference(path.join(dir, 'out_max', 'a8r8g8b8.dxt')).format, 'dxt5');

      // Combined --min-format dxt3 --max-format dxt5: dxt1 -> dxt3, dxt3 -> dxt3, uncompressed -> dxt5
      const rangeRes = runBin(
        ['./*.dxt', '--repack', 'pngs', '-o', 'out_range', '--min-format', 'dxt3', '--max-format', 'dxt5'],
        dir
      );
      assert.strictEqual(rangeRes.status, 0, rangeRes.stderr);

      assert.strictEqual(dxtToPng.inspectDxtReference(path.join(dir, 'out_range', 'dxt1.dxt')).format, 'dxt3');
      assert.strictEqual(dxtToPng.inspectDxtReference(path.join(dir, 'out_range', 'dxt3.dxt')).format, 'dxt3');
      assert.strictEqual(dxtToPng.inspectDxtReference(path.join(dir, 'out_range', 'a4r4g4b4.dxt')).format, 'dxt5');
      assert.strictEqual(dxtToPng.inspectDxtReference(path.join(dir, 'out_range', 'a8r8g8b8.dxt')).format, 'dxt5');

      // Verify clamped DXT5 outputs decode back cleanly to valid PNGs
      const reDecode = runBin(['./out_range/*.dxt', '-o', 'redecoded'], dir);
      assert.strictEqual(reDecode.status, 0, reDecode.stderr);
      assertValidPng(path.join(dir, 'redecoded', 'out_range', 'a8r8g8b8.png'), 512, 512);
      console.log('PASS: --max-format dxt5 and combined --min-format/--max-format clamping verified');
    }

    // 20. --quality (fast, normal, high) and --thread (1, 4, auto) + validation errors
    {
      const dir = path.join(tmpBase, 'quality-and-threads');
      copyFixture(path.join(__dirname, 'dxt1.dxt'), path.join(dir, 'a.dxt'));
      copyFixture(path.join(__dirname, 'dxt1.dxt'), path.join(dir, 'b.dxt'));
      copyFixture(path.join(__dirname, 'dxt1.dxt'), path.join(dir, 'c.dxt'));
      copyFixture(SAMPLE_GTT, path.join(dir, 'tiles.gtt'));

      // Multi-thread forward export (--thread 4)
      const fwdRes = runBin(['./*.{dxt,gtt}', '-o', 'pngs', '--thread', '4'], dir);
      assert.strictEqual(fwdRes.status, 0, fwdRes.stderr);
      assertValidPng(path.join(dir, 'pngs', 'a.png'), 256, 256);
      assertValidPng(path.join(dir, 'pngs', 'tiles_7.png'), 128, 128);

      // Default quality (fast) + --thread auto repack
      const fastRes = runBin(['./*.{dxt,gtt}', '--repack', 'pngs', '-o', 'out_fast', '--thread', 'auto'], dir);
      assert.strictEqual(fastRes.status, 0, fastRes.stderr);
      assert.match(fastRes.stdout, /"quality":"fast"/);

      // Explicit --quality normal + --thread 1
      const normRes = runBin(['a.dxt', '--repack', 'pngs/a.png', '-o', 'out_normal.dxt', '--quality', 'normal', '--thread', '1'], dir);
      assert.strictEqual(normRes.status, 0, normRes.stderr);
      assert.match(normRes.stdout, /"quality":"normal"/);

      // Explicit --quality high
      const highRes = runBin(['a.dxt', '--repack', 'pngs/a.png', '-o', 'out_high.dxt', '--quality', 'high'], dir);
      assert.strictEqual(highRes.status, 0, highRes.stderr);
      assert.match(highRes.stdout, /"quality":"high"/);

      // Fixed-bitrate DXT1: fast, normal, and high MUST produce the exact same file size
      const sizeFast = fs.statSync(path.join(dir, 'out_fast', 'a.dxt')).size;
      const sizeNorm = fs.statSync(path.join(dir, 'out_normal.dxt')).size;
      const sizeHigh = fs.statSync(path.join(dir, 'out_high.dxt')).size;
      assert.strictEqual(sizeFast, sizeNorm);
      assert.strictEqual(sizeFast, sizeHigh);

      // Invalid --quality and --thread values
      const badQuality = runBin(['a.dxt', '--quality', 'ultra'], dir);
      assert.notStrictEqual(badQuality.status, 0);
      assert.match(badQuality.stderr, /Invalid quality/i);

      const badThread = runBin(['a.dxt', '--thread', '0'], dir);
      assert.notStrictEqual(badThread.status, 0);
      assert.match(badThread.stderr, /Invalid thread count/i);

      console.log('PASS: --quality (fast/normal/high) and --thread (1/4/auto) verified');
    }

    // 21. Programmatic DXT APIs: dxtToPngFile, dxtToPngBuffer, dxtToPngStream (from path and Buffer)
    {
      const {
        dxtToPngFile,
        dxtToPngBuffer,
        dxtToPngStream,
        repackDxtToBuffer,
        repackDxtToStream
      } = dxtToPng;

      const dxtBuf = fs.readFileSync(SAMPLE_DXT_2); // dxt1.dxt (256x256)

      // dxtToPngBuffer from path & in-memory Buffer
      const fromPath = await dxtToPngBuffer(SAMPLE_DXT_2);
      const fromMem = await dxtToPngBuffer(dxtBuf);
      assertValidPngBuffer(fromPath.buffer, 256, 256);
      assertValidPngBuffer(fromMem.buffer, 256, 256);
      assert.strictEqual(fromMem.format, 'dxt1');
      assert.ok(fromPath.buffer.equals(fromMem.buffer), 'Path and Buffer inputs must yield identical PNG bytes');

      // dxtToPngStream from in-memory Buffer (zero disk I/O, even with delayed consumption)
      const streamRes = await dxtToPngStream(dxtBuf);
      await new Promise(resolve => setTimeout(resolve, 25));
      const streamedPng = await collectStream(streamRes.stream);
      assertValidPngBuffer(streamedPng, 256, 256);
      assert.strictEqual(streamRes.width, 256);
      assert.strictEqual(streamRes.height, 256);

      // dxtToPngFile + legacy default call
      const outPath = path.join(tmpBase, 'api-dxt', 'out.png');
      const fileRes = await dxtToPngFile(dxtBuf, outPath);
      assertValidPng(fileRes.output, 256, 256);

      const legacyPath = path.join(tmpBase, 'api-dxt', 'legacy.png');
      const legacyRes = await dxtToPng(SAMPLE_DXT_1, legacyPath);
      assertValidPng(legacyRes.output, 16, 16);

      // Pure in-memory repackDxtToBuffer & repackDxtToStream
      const repackedBufRes = await repackDxtToBuffer(dxtBuf, fromMem.buffer, { minFormat: 'dxt3', quality: 'fast' });
      assert.strictEqual(repackedBufRes.format, 'dxt3');
      assert.strictEqual(repackedBufRes.version, 3);
      assert.ok(Buffer.isBuffer(repackedBufRes.buffer));
      const reDecoded = await dxtToPngBuffer(repackedBufRes.buffer);
      assert.strictEqual(reDecoded.format, 'dxt3');
      assertValidPngBuffer(reDecoded.buffer, 256, 256);

      const repackedStreamRes = await repackDxtToStream(dxtBuf, fromMem.buffer);
      const streamedDxt = await collectStream(repackedStreamRes.stream);
      assert.strictEqual(streamedDxt.length, dxtBuf.length);

      console.log('PASS: Programmatic DXT File/Buffer/Stream decode and repack APIs verified');
    }

    // 22. Programmatic GTT APIs: gttToPngFile, gttToPngBuffer, gttToPngStream & in-memory repackGttToBuffer/Stream
    {
      const {
        gttToPngFile,
        gttToPngBuffer,
        gttToPngStream,
        repackGttToBuffer,
        repackGttToStream
      } = dxtToPng;

      const gttBuf = fs.readFileSync(SAMPLE_GTT);

      // gttToPngBuffer (all 8) from Buffer
      const allBuffers = await gttToPngBuffer(gttBuf);
      assert.strictEqual(allBuffers.length, 8);
      for (let i = 0; i < 8; i++) {
        assert.strictEqual(allBuffers[i].index, i);
        assertValidPngBuffer(allBuffers[i].buffer, 128, 128);
      }

      // gttToPngBuffer selective single index & indices array
      const onlyIdx3 = await gttToPngBuffer(gttBuf, { index: 3 });
      assert.strictEqual(onlyIdx3.length, 1);
      assert.strictEqual(onlyIdx3[0].index, 3);
      assert.ok(onlyIdx3[0].buffer.equals(allBuffers[3].buffer));

      // gttToPngStream (selective indices) from Buffer
      const streams = await gttToPngStream(gttBuf, { indices: [0, 5] });
      assert.strictEqual(streams.length, 2);
      const s0 = await collectStream(streams[0].stream);
      const s5 = await collectStream(streams[1].stream);
      assertValidPngBuffer(s0, 128, 128);
      assertValidPngBuffer(s5, 128, 128);

      // gttToPngFile
      const gttFileRes = await gttToPngFile(gttBuf, path.join(tmpBase, 'api-gtt', 'tile.png'), { index: 0 });
      assert.strictEqual(gttFileRes.length, 1);
      assertValidPng(gttFileRes[0].output, 128, 128);

      // Pure in-memory repackGttToBuffer & repackGttToStream
      const pngBufList = allBuffers.map(item => item.buffer);
      const repackedGttBuf = await repackGttToBuffer(gttBuf, pngBufList, { quality: 'fast' });
      assert.strictEqual(repackedGttBuf.blocks, 8);
      assert.strictEqual(repackedGttBuf.buffer.length, gttBuf.length);

      const repackedGttStream = await repackGttToStream(gttBuf, pngBufList, { minFormat: 'dxt3', quality: 'fast' });
      const streamedGtt = await collectStream(repackedGttStream.stream);
      const checkGtt = await gttToPngBuffer(streamedGtt, { index: 0 });
      assert.strictEqual(checkGtt[0].format, 'dxt3');
      assertValidPngBuffer(checkGtt[0].buffer, 128, 128);

      console.log('PASS: Programmatic GTT File/Buffer/Stream decode and repack APIs verified');
    }

    // 23. Dual CJS + ESM package import verification
    {
      const esmCheck = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import def, { dxtToPngFile, dxtToPngBuffer, dxtToPngStream, gttToPngFile, gttToPngBuffer, gttToPngStream, repackDxtToBuffer, repackGttToBuffer } from 'ko-dxt-to-png';
           const res = await dxtToPngBuffer(${JSON.stringify(SAMPLE_DXT_1)});
           if (typeof def !== 'function' || typeof dxtToPngFile !== 'function' || typeof gttToPngStream !== 'function' || res.width !== 16 || !Buffer.isBuffer(res.buffer)) {
             process.exit(1);
           }`
        ],
        { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' }
      );
      assert.strictEqual(esmCheck.status, 0, `ESM import failed:\n${esmCheck.stderr}`);

      const cjsCheck = spawnSync(
        process.execPath,
        [
          '-e',
          `const def = require('ko-dxt-to-png');
           const { dxtToPngFile, dxtToPngBuffer, gttToPngBuffer, repackDxtToBuffer } = require('ko-dxt-to-png');
           if (typeof def !== 'function' || def !== dxtToPngFile || typeof dxtToPngBuffer !== 'function' || typeof gttToPngBuffer !== 'function' || typeof repackDxtToBuffer !== 'function') {
             process.exit(1);
           }`
        ],
        { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' }
      );
      assert.strictEqual(cjsCheck.status, 0, `CJS require failed:\n${cjsCheck.stderr}`);

      console.log('PASS: Dual CommonJS (require) and ES Module (import) exports verified');
    }

    // 24. DXT2 & DXT4 (premultiplied alpha) decode/repack and exclusion from --min-format / --max-format
    {
      const {
        FORMAT_ORDER,
        decodeDxt,
        decodeGtt,
        dxtToPngBuffer,
        encodeNtfBlock,
        inspectDxtReference,
        inspectGttReference,
        repackDxtToBuffer,
        resolveTargetFormat
      } = dxtToPng;

      // dxt2 and dxt4 must NOT be part of FORMAT_ORDER or selectable via min/max bounds
      assert.ok(!FORMAT_ORDER.includes('dxt2'), 'dxt2 must not be in FORMAT_ORDER');
      assert.ok(!FORMAT_ORDER.includes('dxt4'), 'dxt4 must not be in FORMAT_ORDER');
      assert.throws(() => resolveTargetFormat('dxt1', 'dxt2', null), /Invalid format/i);
      assert.throws(() => resolveTargetFormat('dxt1', 'dxt4', null), /Invalid format/i);
      assert.throws(() => resolveTargetFormat('a8r8g8b8', null, 'dxt2'), /Invalid format/i);
      assert.throws(() => resolveTargetFormat('a8r8g8b8', null, 'dxt4'), /Invalid format/i);

      // Bound resolution when original texture is dxt2 or dxt4
      assert.strictEqual(resolveTargetFormat('dxt2', null, null), 'dxt2');
      assert.strictEqual(resolveTargetFormat('dxt4', null, null), 'dxt4');
      assert.strictEqual(resolveTargetFormat('dxt2', 'dxt3', 'dxt5'), 'dxt2');
      assert.strictEqual(resolveTargetFormat('dxt4', 'dxt3', 'dxt5'), 'dxt4');
      assert.strictEqual(resolveTargetFormat('dxt2', 'dxt5', null), 'dxt5');
      assert.strictEqual(resolveTargetFormat('dxt2', null, 'dxt1'), 'dxt1');
      assert.strictEqual(resolveTargetFormat('dxt4', 'a4r4g4b4', null), 'a4r4g4b4');
      assert.strictEqual(resolveTargetFormat('dxt4', null, 'dxt3'), 'dxt3');

      // Real test/dxt4.dxt fixture decode & un-premultiply verification
      const dxt4Path = path.resolve(__dirname, 'dxt4.dxt');
      const dxt4Buf = fs.readFileSync(dxt4Path);
      const dxt4Decoded = await decodeDxt(dxt4Buf);
      assert.strictEqual(dxt4Decoded.format, 'dxt4');
      assert.strictEqual(dxt4Decoded.width, 16);
      assert.strictEqual(dxt4Decoded.height, 16);
      // Corner pixel (0,0) has alpha 0 -> un-premultiplied RGB must be 0,0,0,0
      assert.deepStrictEqual([...dxt4Decoded.data.subarray(0, 4)], [0, 0, 0, 0]);
      // Bright semi-transparent center pixel (8,8) must be un-premultiplied (much brighter than raw premul)
      const centerIdx = (8 * 16 + 8) * 4;
      assert.ok(dxt4Decoded.data[centerIdx + 3] > 100 && dxt4Decoded.data[centerIdx + 3] < 200, 'Expected semi-transparent center pixel');
      assert.ok(dxt4Decoded.data[centerIdx] >= 240 && dxt4Decoded.data[centerIdx + 1] >= 240, 'Expected un-premultiplied bright RGB at center');

      // Repack test/dxt4.dxt -> preserves dxt4 format and exact NTF v3 byte length
      const dxt4Png = await dxtToPngBuffer(dxt4Buf);
      const repackedDxt4 = await repackDxtToBuffer(dxt4Buf, dxt4Png.buffer);
      assert.strictEqual(repackedDxt4.format, 'dxt4');
      assert.strictEqual(repackedDxt4.buffer.length, dxt4Buf.length);
      assert.strictEqual(inspectDxtReference(repackedDxt4.buffer).format, 'dxt4');

      // Repack test/dxt4.dxt with --min-format dxt3 --max-format dxt5 -> still preserves dxt4
      const repackedDxt4Bounded = await repackDxtToBuffer(dxt4Buf, dxt4Png.buffer, { minFormat: 'dxt3', maxFormat: 'dxt5' });
      assert.strictEqual(repackedDxt4Bounded.format, 'dxt4');

      // Synthetic DXT2 round-trip (premultiply on encode, un-premultiply on decode)
      const w = 8;
      const h = 8;
      const rgba = Buffer.alloc(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = 240;     // R
        rgba[i * 4 + 1] = 120; // G
        rgba[i * 4 + 2] = 60;  // B
        rgba[i * 4 + 3] = 128; // A (~50%)
      }
      const dxt2Buf = encodeNtfBlock({
        nameBytes: Buffer.from('test_dxt2.dxt', 'ascii'),
        width: w,
        height: h,
        format: 'dxt2',
        mipMap: 1,
        rgba
      });
      assert.strictEqual(inspectDxtReference(dxt2Buf).format, 'dxt2');

      const dxt2Decoded = await decodeDxt(dxt2Buf);
      assert.strictEqual(dxt2Decoded.format, 'dxt2');
      assert.strictEqual(dxt2Decoded.width, w);
      assert.strictEqual(dxt2Decoded.height, h);
      // After premultiply + DXT2 compress + un-premultiply, RGB should stay close to (240, 120, 60, 128)
      assert.ok(Math.abs(dxt2Decoded.data[0] - 240) <= 25, `Expected R near 240, got ${dxt2Decoded.data[0]}`);
      assert.ok(Math.abs(dxt2Decoded.data[1] - 120) <= 25, `Expected G near 120, got ${dxt2Decoded.data[1]}`);
      assert.ok(Math.abs(dxt2Decoded.data[2] - 60) <= 25, `Expected B near 60, got ${dxt2Decoded.data[2]}`);
      assert.ok(Math.abs(dxt2Decoded.data[3] - 128) <= 20, `Expected A near 128, got ${dxt2Decoded.data[3]}`);

      // Repack DXT2 keeps DXT2 by default and under dxt3..dxt5 bounds
      const dxt2Png = await dxtToPngBuffer(dxt2Buf);
      const repackedDxt2 = await repackDxtToBuffer(dxt2Buf, dxt2Png.buffer, { minFormat: 'dxt3', maxFormat: 'dxt5' });
      assert.strictEqual(repackedDxt2.format, 'dxt2');
      assert.strictEqual(repackedDxt2.buffer.length, dxt2Buf.length);

      // GTT container containing both DXT2 and DXT4 blocks
      const syntheticGtt = Buffer.concat([dxt2Buf, dxt4Buf]);
      const gttInfo = inspectGttReference(syntheticGtt);
      assert.deepStrictEqual(gttInfo.blocks.map(b => b.format), ['dxt2', 'dxt4']);
      const gttDecoded = await decodeGtt(syntheticGtt);
      assert.deepStrictEqual(gttDecoded.map(b => b.format), ['dxt2', 'dxt4']);

      console.log('PASS: DXT2 & DXT4 decode/repack and exclusion from --min-format/--max-format verified');
    }

    // 25. --from-file and @listfile input lists (comments, BOM, UTF-16LE, quotes, globs, stdin, repack, errors)
    {
      const dir = path.join(tmpBase, 'from-file-lists');
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'DirA', 'One.DXT'));
      copyFixture(SAMPLE_DXT_2, path.join(dir, 'Dir With Space', 'Two.dxt'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'GlobDir', 'Three.dxt'));
      copyFixture(SAMPLE_DXT_1, path.join(dir, 'Extra.dxt'));

      // UTF-8 BOM + CRLF + comments + blank lines + quoted path with spaces + duplicate + glob
      const utf8ListContent = [
        '\uFEFF# Comment line',
        '',
        '  DirA/One.DXT  ',
        '"Dir With Space/Two.dxt"',
        'DirA/One.DXT',
        './GlobDir/*.dxt',
        '   # Another comment'
      ].join('\r\n');
      fs.writeFileSync(path.join(dir, 'list.txt'), utf8ListContent, 'utf8');

      // 1) --from-file list.txt -o out_from_file
      const resFromFile = runBin(['--from-file', 'list.txt', '-o', 'out_from_file'], dir);
      assert.strictEqual(resFromFile.status, 0, resFromFile.stderr);
      assertExactEntryName(path.join(dir, 'out_from_file', 'DirA'), 'one.png');
      assertExactEntryName(path.join(dir, 'out_from_file', 'Dir With Space'), 'two.png');
      assertExactEntryName(path.join(dir, 'out_from_file', 'GlobDir'), 'three.png');
      assertValidPng(path.join(dir, 'out_from_file', 'Dir With Space', 'two.png'), 256, 256);

      // 2) @list_utf16.txt with UTF-16LE BOM (PowerShell `>` default encoding) + combined positional + repeatable --from-file
      const utf16Text = 'DirA/One.DXT\r\n';
      const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16Text, 'utf16le')]);
      fs.writeFileSync(path.join(dir, 'list_utf16.txt'), utf16Buf);
      fs.writeFileSync(path.join(dir, 'list_extra.txt'), "'Dir With Space/Two.dxt'\n", 'utf8');

      const resAtCombined = runBin(
        ['@list_utf16.txt', 'Extra.dxt', '--from-file', 'list_extra.txt', '-o', 'out_at'],
        dir
      );
      assert.strictEqual(resAtCombined.status, 0, resAtCombined.stderr);
      assertExactEntryName(path.join(dir, 'out_at', 'DirA'), 'one.png');
      assertExactEntryName(path.join(dir, 'out_at', 'Dir With Space'), 'two.png');
      assertExactEntryName(path.join(dir, 'out_at'), 'extra.png');
      assertValidPng(path.join(dir, 'out_at', 'extra.png'), 16, 16);

      // 3) --from-file - (stdin)
      const resStdin = spawnSync(
        process.execPath,
        [BIN_PATH, '--from-file', '-', '-o', 'out_stdin'],
        { cwd: dir, encoding: 'utf8', input: '# from stdin\nDirA/One.DXT\nExtra.dxt\n' }
      );
      assert.strictEqual(resStdin.status, 0, resStdin.stderr);
      assertExactEntryName(path.join(dir, 'out_stdin', 'DirA'), 'one.png');
      assertExactEntryName(path.join(dir, 'out_stdin'), 'extra.png');

      // 4) @list.txt with --repack
      const resRepack = runBin(
        ['@list.txt', '--repack', 'out_from_file', '-o', 'out_repacked'],
        dir
      );
      assert.strictEqual(resRepack.status, 0, resRepack.stderr);
      assertExactEntryName(path.join(dir, 'out_repacked', 'DirA'), 'one.dxt');
      assertExactEntryName(path.join(dir, 'out_repacked', 'Dir With Space'), 'two.dxt');
      assertExactEntryName(path.join(dir, 'out_repacked', 'GlobDir'), 'three.dxt');

      // 5) Error cases: missing list file, directory as list file, empty/comments-only list file
      const resMissingFlag = runBin(['--from-file', 'no_such_list.txt'], dir);
      assert.notStrictEqual(resMissingFlag.status, 0);
      assert.match(resMissingFlag.stderr, /File list not found/i);

      const resMissingAt = runBin(['@no_such_list.txt'], dir);
      assert.notStrictEqual(resMissingAt.status, 0);
      assert.match(resMissingAt.stderr, /File list not found/i);

      const resDirList = runBin(['--from-file', 'DirA'], dir);
      assert.notStrictEqual(resDirList.status, 0);
      assert.match(resDirList.stderr, /not a file/i);

      fs.writeFileSync(path.join(dir, 'empty.txt'), '# only comments\n\n   \n', 'utf8');
      const resEmpty = runBin(['@empty.txt'], dir);
      assert.notStrictEqual(resEmpty.status, 0);
      assert.match(resEmpty.stderr, /No input files or patterns found/i);

      console.log('PASS: --from-file and @listfile (UTF-8/UTF-16LE, comments, quotes, globs, stdin, repack, errors) verified');
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

runAllTests()
  .then(() => {
    console.log('\nALL TESTS PASSED!');
  })
  .catch(err => {
    console.error('TEST FAILED!');
    console.error(err);
    process.exitCode = 1;
  });
