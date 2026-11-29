slitherWasm
================

A copy of [slither](https://github.com/jonathanolson/slither) by Jonathan Olson (MIT, see `LICENSE`) that keeps the same UI
and moves the hot puzzle logic (solving and generation) into a Rust → WebAssembly core under `wasm/`.

`npm run dev` at the root of the project to start the server, then navigate to the URL (e.g. http://localhost:5173/).

`npm run build` to build the project (can then be served from the `dist` directory).

`npx eslint .` to lint.

## Offline

Playing and creating puzzles works offline once a page has been opened, and updates only download when you ask:

- `offline/vite-plugin-offline.js` copies the service worker (`offline/sw.js`) to `dist/sw.js` unchanged, and writes
  `dist/offline-manifest.json`: every file of the build with a hash of its contents and its size, and which files to
  precache (`play.html` and everything it can load, except puzzle scanning, which is OpenCV and Tesseract, many
  megabytes). Since `sw.js` doesn't change between deploys, browsers (which re-check it on every launch) don't install
  anything new on their own.
- The first visit precaches those files in the background after the page has loaded. Scanning and the other pages are
  cached the first time they're used, so they work offline after that.
- Files are stored by content hash, and the service worker serves exactly the files of the installed build's manifest
  (chunk names aren't content-hashed, so this keeps a page from mixing two builds).
- Each time the app is opened (at most once a minute), the play page fetches the manifest (about 6 KB, bypassing the
  HTTP cache) to see whether there's a newer build. If there is, it shows "Update available (size)", the size of the
  files whose contents changed. Tapping it downloads only those (plus changed versions of on-demand files already in
  use, e.g. the scanner), switches to the new build once everything is there, deletes files no longer referenced, and
  reloads. Until then the installed version keeps working, offline too.
- Installs from before this scheme (one cache per build) are migrated on their first update, reusing every file whose
  contents still match.

Tesseract.js (OCR for scanning) is pointed at local copies of its worker, core and English training data under
`tesseract/` instead of its default CDN. The dev server doesn't use the service worker.

## WebAssembly core

`wasm/` is a Rust crate compiled to `wasm32-unknown-unknown`: a compact CDCL SAT solver (`sat.rs`) and the Slitherlink
encoding on top of it (`solver.rs`), which finds loops satisfying the clues by excluding sub-loops lazily. It replaces the
MiniSat (Emscripten) solver used by `satSolve`, without MiniSat's fixed 64 MB heap or keeping JS copies of clauses.

- `npm run build:wasm` builds it (needs Rust with the `wasm32-unknown-unknown` target) and embeds the module in
  `src/wasm/slitherCoreWasm.ts`, which is committed, so the app builds without Rust.
- `src/wasm/slitherCore.ts` is the JS side: each board is registered once, and solves pass face values and edge states
  through linear memory.
- `npm run test:solver` checks it against the original MiniSat-based solver on random states.
- `node test/node/run.mjs test/node/generationBenchmark.ts <size> <difficulty> <count>` times puzzle generation.
