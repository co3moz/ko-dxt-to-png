# Knight Online DXT to PNG Converter

This application converts Knight Online texture files (`.dxt`) to modern `.png` files.

![](doc/a1r5g5b5.png)

## Install

- Install Node.js
- Optional global install: `npm i ko-dxt-to-png -g`

## Usage

Convert a single file (outputs `file.png` next to `file.dxt`):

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

## Options

- `-o, --output <path>`: Output file, directory, or wildcard pattern (`test.png`, `output`, `output/**/*.test.png`, `output/*.png`).
- `-I, --preserve-case`: Disable default lowercase filenames/extensions and preserve original casing (e.g. `TestFile.DXT` -> `TestFile.PNG` instead of `testfile.png`). Directory casing is always preserved.
- `-f, --force`: Overwrite existing output files instead of warning and skipping.
- `-V, --version`: Show version number.
- `-h, --help`: Show help and examples.
