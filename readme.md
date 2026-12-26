# Knight Online DXT to PNG Converter

This application converts Knight Online texture files (`.dxt` and multi-texture `.gtt` terrain packs) to `.png`, and can repack edited or upscaled `.png` files back into Knight Online `.dxt`/`.gtt` textures using the original files as references.

![](doc/a1r5g5b5.png)

## Install

- Install Node.js
- Optional global install: `npm i ko-dxt-to-png -g`

## Usage (DXT / GTT -> PNG)

Convert a single `.dxt` file (outputs `file.png` next to `file.dxt`):

```sh
npx ko-dxt-to-png file.dxt
```

Convert a single file to a specific output file:

```sh
npx ko-dxt-to-png file.dxt -o test.png
```

Convert all `.dxt` files recursively, writing `<name>.png` next to each source file:

```sh
npx ko-dxt-to-png "./**/*.dxt"
```

Convert recursively into an output directory while preserving original folder structure (`./output/<original-path>/<name>.png`):

```sh
npx ko-dxt-to-png "./**/*.dxt" -o output
```

Preserve original folder structure while customizing the output filename/extension:

```sh
npx ko-dxt-to-png "./**/*.dxt" -o "output/**/*.test.png"
```

Flatten all matched files into a single output directory (`./output/<name>.png`, ignoring original paths; warns and skips if a file already exists):

```sh
npx ko-dxt-to-png "./**/*.dxt" -o "output/*.png"
```

### `.gtt` Terrain Texture Packs

`.gtt` files contain multiple NTF/DXT textures packed sequentially (typically 8 tiles). Each embedded texture is detected dynamically by scanning `NTF` headers and exported in order as `<name>_<index>.png` (0-indexed, including duplicate blocks):

```sh
npx ko-dxt-to-png "./dtex/**/*.gtt" -o hd
# -> hd/dtex/04el_ground_01_0_0.png .. hd/dtex/04el_ground_01_0_7.png
```

You can also convert both `.dxt` and `.gtt` in a single command:

```sh
npx ko-dxt-to-png "./**/*.{dxt,gtt}" -o output
```

### Reading Inputs from a Text File (`--from-file` / `@list`)

To process a specific list of files or glob patterns from a `.txt` file (one entry per line; blank lines and `#` comments are ignored, UTF-8/UTF-16LE BOM and quoted paths are supported), use `--from-file <path>` or the shorthand `@<path>`:

```sh
npx ko-dxt-to-png --from-file list.txt -o output
npx ko-dxt-to-png @list.txt -o output

# Also works with --repack, multiple list files, or stdin ("-")
npx ko-dxt-to-png @list.txt --repack output_4x -o output_dxt
cat list.txt | npx ko-dxt-to-png --from-file - -o output
```

## Repacking (PNG -> DXT / GTT)

Use `--repack <png-path>` with the original `.dxt`/`.gtt` files as references to rebuild textures from edited or upscaled PNGs (for example after 4× upscaling `output` into `output_4x`). Outputs are always written as unencrypted NTF v3 (`NTF\x03`) with mipmaps and 16-bit fallback chains matching Knight Online's format; files without a matching PNG are skipped with a warning.

```sh
# 1. Export original textures
npx ko-dxt-to-png "./**/*.{dxt,gtt}" -o output

# 2. Upscale/edit PNGs into output_4x, then repack using original files as reference
npx ko-dxt-to-png "./**/*.{dxt,gtt}" --repack output_4x -o output_dxt

# Upgrade lower-quality formats (e.g. DXT1 -> DXT3) without downgrading higher formats
npx ko-dxt-to-png "./**/*.{dxt,gtt}" --repack output_4x -o output_dxt --min-format dxt3

# Clamp uncompressed formats (e.g. A8R8G8B8/A4R4G4B4 -> DXT5) to save VRAM/disk size
npx ko-dxt-to-png "./**/*.{dxt,gtt}" --repack output_4x -o output_dxt --max-format dxt5

# Combine bounds, compression quality, and worker threads
npx ko-dxt-to-png "./**/*.{dxt,gtt}" --repack output_4x -o output_dxt --min-format dxt3 --max-format dxt5 --quality fast --thread 4

# Repack a single .dxt from a single .png
npx ko-dxt-to-png file.dxt --repack file_4x.png -o file_4x.dxt
```

Format quality order (`--min-format` / `--max-format`): `dxt1` < `dxt3` < `dxt5` < `a1r5g5b5` < `a4r4g4b4` < `x8r8g8b8` < `a8r8g8b8`.

> Note: Always wrap glob patterns (`./**/*.dxt`, `output/*.png`, etc.) in quotes in Bash/Zsh/Git Bash so the shell does not expand them before passing them to `ko-dxt-to-png`.

## Options

- `-o, --output <path>`: Output file, directory, or wildcard pattern (`test.png`, `output`, `output/**/*.test.png`, `output/*.png`).
- `--from-file <path>`: Read input file paths or glob patterns from a text file (one per line; supports `-` for stdin and can be repeated; shorthand `@<path>` as a positional argument).
- `--repack <pngPath>`: Repack reference `.dxt`/`.gtt` files using PNGs from a directory or single PNG file.
- `--min-format <format>`: Minimum target texture format when repacking (`dxt1`, `dxt3`, `dxt5`, `a1r5g5b5`, `a4r4g4b4`, `x8r8g8b8`, `a8r8g8b8`).
- `--max-format <format>`: Maximum target texture format when repacking (clamps higher/uncompressed formats down, e.g. `a8r8g8b8` -> `dxt5`).
- `-q, --quality <level>`: DXT compression quality when repacking: `fast` (default, range fit), `normal` (cluster fit), or `high` (iterative cluster fit). Does not change file size (DXT is fixed-bitrate), only speed vs visual precision.
- `-t, --thread <count>`: Number of worker threads (default `2`; pass a positive integer like `4`/`8` or `auto` to use all CPU cores).
- `-I, --preserve-case`: Disable default lowercase filenames/extensions and preserve original casing (e.g. `TestFile.DXT` -> `TestFile.PNG` instead of `testfile.png`). Directory casing is always preserved.
- `-f, --force`: Overwrite existing output files instead of warning and skipping.
- `-V, --version`: Show version number.
- `-h, --help`: Show help and examples.

## Programmatic API

Supports both **CommonJS** (`require`) and **ES Modules** (`import`). All functions accept either a file path (`string`) or an in-memory `Buffer` / `Uint8Array`, so you can convert or repack textures directly in memory or pipe them to HTTP responses / network streams without writing temporary files.

```js
// ESM (import)
import {
  dxtToPngFile,
  dxtToPngBuffer,
  dxtToPngStream,
  gttToPngFile,
  gttToPngBuffer,
  gttToPngStream,
  repackDxtToFile,
  repackDxtToBuffer,
  repackDxtToStream,
  repackGttToFile,
  repackGttToBuffer,
  repackGttToStream
} from 'ko-dxt-to-png';

// Or CommonJS (require)
// const { dxtToPngFile, dxtToPngBuffer, ... } = require('ko-dxt-to-png');

// DXT -> PNG (File / Buffer / Stream)
await dxtToPngFile('item.dxt', 'item.png');
const { buffer, width, height, format } = await dxtToPngBuffer('item.dxt');
const { stream } = await dxtToPngStream(dxtBuffer); // stream.pipe(httpResponse)

// GTT -> PNG (all tiles or selective { index } / { indices })
await gttToPngFile('04el_ground_01_0.gtt', 'out/tile.png'); // tile_0.png .. tile_7.png
const tiles = await gttToPngBuffer('04el_ground_01_0.gtt'); // [{ index, buffer, width, height, format }, ...]
const [tile3] = await gttToPngStream(gttBuffer, { index: 3 }); // tile3.stream.pipe(res)

// PNG -> DXT / GTT (File / Buffer / Stream)
const repacked = await repackDxtToBuffer(origDxtBuffer, upscaledPngBuffer, {
  minFormat: 'dxt3',
  maxFormat: 'dxt5',
  quality: 'fast'
});
const { stream: dxtStream } = await repackDxtToStream('item.dxt', 'item_4x.png');
await repackGttToFile('04el_ground_01_0.gtt', pngPathsOrBuffers, 'out.gtt', { minFormat: 'dxt3' });
```
