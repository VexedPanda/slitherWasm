// Makes the site work offline:
// - Serves/emits the files Tesseract.js (puzzle scanning) would otherwise load from a CDN (its worker, its WebAssembly
//   core, and the English training data) under `tesseract/`, see src/scan/scanFaceValues.ts.
// - Copies the service worker (offline/sw.js, registered by src/offline/registerServiceWorker.ts) to sw.js unchanged, and
//   writes offline-manifest.json, which lists every file of the build with a hash of its contents and its size, and
//   which files to precache (what's needed to play and create puzzles). Everything else (the scanner, other pages) is
//   cached when first used. sw.js stays byte-identical across builds, so deploys don't make browsers install anything;
//   the app looks at the (small) manifest instead, and downloads changed files only when the user asks (see sw.js).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const packageDir = (name) => path.dirname(require.resolve(`${name}/package.json`));

// Published name (under tesseract/) => source file
const tesseractFiles = () => {
  const tesseractDir = packageDir('tesseract.js');
  const coreDir = packageDir('tesseract.js-core');
  const engDir = packageDir('@tesseract.js-data/eng');
  return {
    'worker.min.js': path.join(tesseractDir, 'dist/worker.min.js'),
    // We only use the LSTM engine (the default), which picks one of these depending on the browser's SIMD support
    'tesseract-core-lstm.wasm.js': path.join(coreDir, 'tesseract-core-lstm.wasm.js'),
    'tesseract-core-simd-lstm.wasm.js': path.join(coreDir, 'tesseract-core-simd-lstm.wasm.js'),
    'tesseract-core-relaxedsimd-lstm.wasm.js': path.join(coreDir, 'tesseract-core-relaxedsimd-lstm.wasm.js'),
    // The LSTM engine's (default) model
    'eng.traineddata.gz': path.join(engDir, '4.0.0_best_int/eng.traineddata.gz'),
  };
};

const MANIFEST = 'offline-manifest.json';

// Hash of a file's contents, as sw.js computes it (SHA-256, truncated to HASH_LENGTH hex digits there)
const hashOf = (contents) => createHash('sha256').update(contents).digest('hex').slice(0, 16);

// Pages to precache, with what they can load
const PRECACHED_PAGES = ['play.html'];

// Not precached, since it's large and optional: puzzle scanning (OpenCV and Tesseract, loaded on demand)
const isScanning = (output) =>
  output.fileName.startsWith('tesseract/') ||
  (output.type === 'chunk' &&
    Object.keys(output.modules).some((id) => /\/src\/scan\/|@techstark\/opencv-js|tesseract\.js/.test(id)));

const listFiles = (dir, prefix = '') =>
  fs.existsSync(dir) ?
    fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap((entry) =>
        entry.isDirectory() ?
          listFiles(path.join(dir, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`],
      )
  : [];

// Everything (in the bundle, or a public file) that the precached pages can (transitively) load, except scanning
const getReachableFiles = (bundle, publicFiles) => {
  const fileNames = [...Object.keys(bundle), ...publicFiles];
  const reachable = new Set();
  const queue = [];
  const add = (fileName) => {
    if (reachable.has(fileName)) {
      return;
    }
    if (bundle[fileName] ? !isScanning(bundle[fileName]) : publicFiles.includes(fileName)) {
      reachable.add(fileName);
      if (bundle[fileName]) {
        queue.push(fileName);
      }
    }
  };

  PRECACHED_PAGES.forEach(add);

  while (queue.length) {
    const output = bundle[queue.shift()];
    if (output.type === 'chunk') {
      output.imports.forEach(add);
      output.dynamicImports.forEach(add);
      output.viteMetadata?.importedCss.forEach(add);
      output.viteMetadata?.importedAssets.forEach(add);
    }

    // Catches what's only referenced by URL, e.g. the scripts in HTML pages, and workers
    const source = output.type === 'chunk' ? output.code : output.source;
    if (typeof source === 'string') {
      fileNames.filter((fileName) => source.includes(path.posix.basename(fileName))).forEach(add);
    }
  }
  return [...reachable];
};

export default function offline() {
  let config;

  return {
    name: 'slither-offline',

    configResolved(resolvedConfig) {
      config = resolvedConfig;
    },

    configureServer(server) {
      const files = tesseractFiles();
      server.middlewares.use((req, res, next) => {
        const match = /^\/tesseract\/([^/?#]+)/.exec(req.url ?? '');
        const file = match && files[match[1]];
        if (!file) {
          next();
          return;
        }
        res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      });
    },

    generateBundle() {
      if (config.command !== 'build') {
        return;
      }
      for (const [name, file] of Object.entries(tesseractFiles())) {
        this.emitFile({ type: 'asset', fileName: `tesseract/${name}`, source: fs.readFileSync(file) });
      }
    },

    writeBundle(outputOptions, bundle) {
      const outDir = outputOptions.dir ?? config.build.outDir;
      const publicFiles = config.publicDir ? listFiles(config.publicDir) : [];
      const precache = getReachableFiles(bundle, publicFiles).sort();

      fs.copyFileSync(path.join(import.meta.dirname, 'sw.js'), path.join(outDir, 'sw.js'));

      // Every file the site has (so files loaded on demand are also served from the same build), except the service
      // worker and the manifest themselves
      const files = {};
      for (const file of listFiles(outDir).sort()) {
        if (file !== 'sw.js' && file !== MANIFEST) {
          const contents = fs.readFileSync(path.join(outDir, file));
          files[file] = { hash: hashOf(contents), size: contents.length };
        }
      }
      const version = hashOf(
        Object.entries(files)
          .map(([file, { hash }]) => `${file} ${hash}\n`)
          .join(''),
      );
      fs.writeFileSync(path.join(outDir, MANIFEST), JSON.stringify({ version, precache, files }));

      const totalBytes = precache.reduce((sum, file) => sum + files[file].size, 0);
      config.logger.info(
        `[offline] ${MANIFEST} lists ${Object.keys(files).length} files, precaching ${precache.length} (${(totalBytes / 1024 / 1024).toFixed(1)} MB), version ${version}`,
      );
    },
  };
}
