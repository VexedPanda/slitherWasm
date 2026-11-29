// Service worker that makes the site work offline (registered by src/offline/registerServiceWorker.ts). It's copied to
// dist/sw.js unchanged when building (the dev server doesn't use it), so its bytes only change when this file does.
// That matters, since browsers re-download sw.js on every launch and treat any change as a new version to install.
//
// What each build contains is in a separate manifest, offline-manifest.json, written by vite-plugin-offline.js:
//   { version, precache: [path], files: { [path]: { hash, size } } }
// listing every file of the build with a hash of its contents, and which ones are needed to play and create puzzles
// (play.html and what it loads, except the scanner).
//
// Files are stored content-addressed (keyed by their hash) in one cache, STORE_CACHE. The installed ("active") manifest
// maps each path to the hash to serve, so pages always get files from one build, even though chunk names aren't
// content-hashed. Files are served from the store first; files that aren't stored yet (the scanner, other pages) are
// downloaded the first time they're used, checked against the active manifest's hash, and kept for offline use.
//
// - First install: downloads the manifest and every precached file (in the background, after the page has loaded).
//   Installs from before this scheme (caches named slither-offline-<version>, one per build) are migrated: any file
//   whose contents match the new manifest's hash is copied over instead of being downloaded again.
// - Updates only happen when the user asks. Opening (loading) the app downloads nothing but sw.js (which the browser
//   byte-compares) and the small manifest, to see whether there's a newer build. If there is, the page offers it,
//   with the size of the files that would actually need downloading. Applying it downloads only the files whose hashes
//   aren't stored yet (precached files, and changed versions of on-demand files that were in use), switches the active
//   manifest in one write once every file is present, deletes stored files that no manifest references, and tells the
//   pages to reload. Until then (and if the download fails part way) the installed version keeps working, offline too.
// - A new version of this script (only when its own logic changes) takes over right away, keeping the installed build.
//
// Stored files never expire on their own: they're kept until an update replaces them, or the browser evicts the site's
// storage (registerServiceWorker.ts asks for it to be persistent).

const STORE_CACHE = 'slither-store';
const META_CACHE = 'slither-meta';
// Caches of the service worker before this one: one per build, keyed by URL
const OLD_CACHE_PREFIX = 'slither-offline-';

const MANIFEST_PATH = 'offline-manifest.json';
// Must match vite-plugin-offline.js
const HASH_LENGTH = 16;
// The page looks for a newer build each time the app is opened; this only stops repeated checks in quick succession
// (e.g. several tabs, or reloads)
const CHECK_INTERVAL = 60 * 1000;
const PARALLEL_DOWNLOADS = 4;

const SCOPE = new URL(self.registration.scope);
// Cache keys aren't requested by pages, they only need to be unique URLs
const metaKey = (name) => new URL(`__offline__/${name}.json`, SCOPE).href;
const fileKey = (hash) => new URL(`__offline__/files/${hash}`, SCOPE).href;

const CONTENT_TYPES = {
  css: 'text/css',
  gz: 'application/gzip',
  html: 'text/html',
  ico: 'image/x-icon',
  js: 'text/javascript',
  json: 'application/json',
  png: 'image/png',
  svg: 'image/svg+xml',
  wasm: 'application/wasm',
};
const contentTypeOf = (path) => CONTENT_TYPES[/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase()];

// Small JSON records (the manifests and when we last checked for updates), kept in META_CACHE
const readRecord = async (name) => {
  const response = await (await caches.open(META_CACHE)).match(metaKey(name));
  return response ? response.json() : null;
};
const writeRecord = async (name, value) => {
  await (await caches.open(META_CACHE)).put(metaKey(name), new Response(JSON.stringify(value)));
};
const deleteRecord = async (name) => {
  await (await caches.open(META_CACHE)).delete(metaKey(name));
};

// The installed manifest, null until the first install has finished
let activeManifest;
const getActiveManifest = async () => {
  if (activeManifest === undefined) {
    activeManifest = await readRecord('active');
  }
  return activeManifest;
};
const setActiveManifest = async (manifest) => {
  // A single write, so the switch to a new build is atomic
  await writeRecord('active', manifest);
  activeManifest = manifest;
};

const hashOf = async (buffer) => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, HASH_LENGTH);
};

const storedHashes = async () => {
  const keys = await (await caches.open(STORE_CACHE)).keys();
  return new Set(keys.map((request) => request.url.slice(request.url.lastIndexOf('/') + 1)));
};

const storeFile = async (hash, buffer, path, contentType) => {
  const headers = { 'Content-Type': contentTypeOf(path) ?? contentType ?? 'application/octet-stream' };
  await (await caches.open(STORE_CACHE)).put(fileKey(hash), new Response(buffer, { headers }));
};

// Downloads a file, checks it against the manifest and stores it. Revalidates any copy in the HTTP cache (which is
// usually still fresh right after the page loaded), so an unchanged file costs a 304, while a stale one is caught by
// the hash check.
const downloadFile = async (path, entry) => {
  const response = await fetch(new URL(path, SCOPE), { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Downloading ${path} failed: ${response.status}`);
  }
  const buffer = await response.arrayBuffer();
  const hash = await hashOf(buffer);
  // Kept even if it doesn't match: it's whatever the server has now, so likely part of the next build
  await storeFile(hash, buffer, path, response.headers.get('Content-Type'));
  if (hash !== entry.hash) {
    throw new Error(`${path} changed on the server while updating`);
  }
};

// Bypasses the HTTP cache, which GitHub Pages lets keep files for 10 minutes
const fetchManifest = async () => {
  const response = await fetch(new URL(MANIFEST_PATH, SCOPE), { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`Downloading ${MANIFEST_PATH} failed: ${response.status}`);
  }
  const manifest = await response.json();
  if (typeof manifest?.version !== 'string' || !manifest.files || !Array.isArray(manifest.precache)) {
    throw new Error(`Invalid ${MANIFEST_PATH}`);
  }
  return manifest;
};

// What needs downloading to switch from `current` (null on the first install) to `next`: the precached files, plus new
// versions of the on-demand files (e.g. the scanner) that were in use, so they keep working offline. Only files whose
// contents aren't stored yet, each once.
const getFilesToDownload = (current, next, stored) => {
  const paths = new Set(next.precache);
  if (current) {
    for (const path of Object.keys(next.files)) {
      const currentEntry = current.files[path];
      if (currentEntry && stored.has(currentEntry.hash)) {
        paths.add(path);
      }
    }
  }
  const files = new Map();
  for (const path of paths) {
    const entry = next.files[path];
    if (entry && !stored.has(entry.hash) && !files.has(entry.hash)) {
      files.set(entry.hash, [path, entry]);
    }
  }
  return [...files.values()];
};
const totalSize = (files) => files.reduce((sum, [, entry]) => sum + entry.size, 0);

const downloadFiles = async (files, onProgress) => {
  let done = 0;
  const queue = [...files];
  await Promise.all(
    Array.from({ length: PARALLEL_DOWNLOADS }, async () => {
      while (queue.length) {
        const [path, entry] = queue.shift();
        await downloadFile(path, entry);
        done += entry.size;
        onProgress?.(done);
      }
    }),
  );
};

// Maps a URL to the path of a file in the build (relative to the scope), or null if it's outside the site
const pathOf = (url) => {
  const parsed = new URL(url);
  if (parsed.origin !== SCOPE.origin || !parsed.pathname.startsWith(SCOPE.pathname)) {
    return null;
  }
  return decodeURIComponent(parsed.pathname.slice(SCOPE.pathname.length));
};

// Finds the manifest entry for a path. Pages are linked without extensions (e.g. `./play`) and as directories (`./`).
// Query parameters were already dropped by pathOf (the site is static, so they never change which file is served).
const findFile = (manifest, path, isNavigation) => {
  const candidates = [path];
  if (isNavigation) {
    if (path === '' || path.endsWith('/')) {
      candidates.push(`${path}index.html`);
    } else if (!/\.[a-z0-9]+$/i.test(path)) {
      candidates.push(`${path}.html`);
    }
  }
  const found = candidates.find((candidate) => manifest.files[candidate]);
  return found ? [found, manifest.files[found]] : null;
};

// Copies files from the caches of the previous service worker (one per build, keyed by URL) wherever their contents
// match the manifest, so existing installs don't download them again. Includes files that were cached on first use.
const migrateOldCaches = async (manifest) => {
  const stored = await storedHashes();
  for (const cacheName of await caches.keys()) {
    if (!cacheName.startsWith(OLD_CACHE_PREFIX)) {
      continue;
    }
    const cache = await caches.open(cacheName);
    for (const request of await cache.keys()) {
      const path = pathOf(request.url);
      const found = path === null ? null : findFile(manifest, path, true);
      if (!found || stored.has(found[1].hash)) {
        continue;
      }
      const response = await cache.match(request);
      if (!response?.ok) {
        continue;
      }
      const buffer = await response.arrayBuffer();
      const hash = await hashOf(buffer);
      if (hash === found[1].hash) {
        await storeFile(hash, buffer, found[0], response.headers.get('Content-Type'));
        stored.add(hash);
      }
    }
  }
};

// Deletes stored files that neither the active nor a pending manifest references, and the previous worker's caches
const collectGarbage = async () => {
  const manifests = [await getActiveManifest(), await readRecord('pending')].filter(Boolean);
  const referenced = new Set(manifests.flatMap((manifest) => Object.values(manifest.files).map((entry) => entry.hash)));
  const store = await caches.open(STORE_CACHE);
  for (const request of await store.keys()) {
    if (!referenced.has(request.url.slice(request.url.lastIndexOf('/') + 1))) {
      await store.delete(request);
    }
  }
  for (const cacheName of await caches.keys()) {
    if (cacheName.startsWith(OLD_CACHE_PREFIX)) {
      await caches.delete(cacheName);
    }
  }
};

// Downloads the latest build (reusing what the previous worker's caches have) and makes it the active one
const installLatest = async () => {
  const manifest = await fetchManifest();
  await migrateOldCaches(manifest);
  await downloadFiles(getFilesToDownload(null, manifest, await storedHashes()));
  await setActiveManifest(manifest);
  await writeRecord('state', { lastCheck: Date.now() });
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      if (await getActiveManifest()) {
        // Only this script changed (a build is already installed): take over now, serving the same files
        await self.skipWaiting();
        return;
      }

      // First install, or a migration from the previous service worker. A migration waits (as usual) until every tab
      // using the previous worker has closed, so a page never mixes files from two builds.
      await installLatest();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await collectGarbage();
      await self.clients.claim();
    })(),
  );
});

// Messages to the pages (see registerServiceWorker.ts):
//   { status: 'none' }: no update known
//   { status: 'available', bytes }: a newer build exists, and switching to it means downloading `bytes`
//   { status: 'downloading', bytes, done }
//   { status: 'error', message }: the download failed (the installed version is unaffected)
//   { status: 'ready' }: switched to the new build, so the pages should reload
const broadcast = async (message) => {
  for (const client of await self.clients.matchAll({ type: 'window' })) {
    client.postMessage({ source: 'slither-offline', ...message });
  }
};

const describeUpdate = async (active, pending) => {
  if (!pending || pending.version === active.version) {
    return { status: 'none' };
  }
  return { status: 'available', bytes: totalSize(getFilesToDownload(active, pending, await storedHashes())) };
};

const checkForUpdate = async () => {
  const active = await getActiveManifest();
  const manifest = await fetchManifest();
  await writeRecord('state', { lastCheck: Date.now() });
  if (manifest.version === active.version) {
    await deleteRecord('pending');
  } else {
    await writeRecord('pending', manifest);
  }
  return describeUpdate(active, manifest);
};

let updateProgress = null;
let updatePromise = null;
let reinstallPromise = null;

// Called when a page loads: tells it about a known update, and looks for one if we haven't in a while
const handleStatus = async (client) => {
  const active = await getActiveManifest();
  if (!active) {
    // The stored files are gone (e.g. the browser cleared the site's storage, but kept this worker): install again
    reinstallPromise ??= installLatest().finally(() => {
      reinstallPromise = null;
    });
    await reinstallPromise;
    return;
  }
  const reply = (message) => client.postMessage({ source: 'slither-offline', ...message });
  if (updateProgress) {
    reply(updateProgress);
    return;
  }
  reply(await describeUpdate(active, await readRecord('pending')));

  const lastCheck = (await readRecord('state'))?.lastCheck ?? 0;
  const sinceLastCheck = Date.now() - lastCheck;
  if (!(sinceLastCheck >= 0 && sinceLastCheck < CHECK_INTERVAL)) {
    try {
      reply(await checkForUpdate());
    } catch (e) {
      // Probably offline: try again next time
      console.warn('Checking for updates failed', e);
    }
  }
};

const update = async () => {
  const active = await getActiveManifest();
  // Re-read the manifest, in case another build was published since the last check
  const next = await fetchManifest();
  if (next.version === active.version) {
    await deleteRecord('pending');
    await broadcast({ status: 'none' });
    return;
  }
  await writeRecord('pending', next);

  const files = getFilesToDownload(active, next, await storedHashes());
  const bytes = totalSize(files);
  let lastBroadcast = 0;
  const progress = (done) => {
    updateProgress = { status: 'downloading', bytes, done };
    if (Date.now() - lastBroadcast > 250 || done === bytes) {
      lastBroadcast = Date.now();
      broadcast(updateProgress);
    }
  };
  progress(0);
  await downloadFiles(files, progress);

  // Every file is present
  await setActiveManifest(next);
  await deleteRecord('pending');
  await writeRecord('state', { lastCheck: Date.now() });
  await collectGarbage();
  await broadcast({ status: 'ready' });
};

// Applies an update. If one is already running (e.g. the page asked again after hearing nothing for a while), it just
// continues; if this worker was stopped part way, the files already downloaded are kept, so a retry continues too.
const handleUpdate = () => {
  updatePromise ??= update()
    .catch(async (e) => {
      console.warn('Updating failed', e);
      await broadcast({ status: 'error', message: `${e?.message ?? e}` });
    })
    .finally(() => {
      updateProgress = null;
      updatePromise = null;
    });
  return updatePromise;
};

self.addEventListener('message', (event) => {
  if (event.data?.type === 'status' && event.source) {
    event.waitUntil(handleStatus(event.source));
  } else if (event.data?.type === 'update') {
    event.waitUntil(handleUpdate());
  }
});

// Serves a stored file. Its Content-Type is set by its path, since the same contents could be stored for two paths.
const serveStored = (response, path) => {
  const contentType = contentTypeOf(path);
  if (!contentType || response.headers.get('Content-Type') === contentType) {
    return response;
  }
  return new Response(response.body, { headers: { 'Content-Type': contentType } });
};

const respond = async (request, path) => {
  const manifest = await getActiveManifest();
  const found = manifest && findFile(manifest, path, request.mode === 'navigate');
  if (!found) {
    // Not part of the build (e.g. sw.js and the manifest themselves): just use the network
    return fetch(request);
  }
  const [filePath, entry] = found;
  const stored = await (await caches.open(STORE_CACHE)).match(fileKey(entry.hash));
  if (stored) {
    return serveStored(stored, filePath);
  }

  // Only loaded on demand (e.g. the scanner, other pages): download it, keeping it for offline use. If the server has a
  // newer build than the installed one, its contents won't match the hash. It's served anyway (there's nothing better,
  // and it's kept by its own hash in case that build gets installed), but the installed build still expects the old
  // file, so it'll be fetched again next time.
  const response = await fetch(new URL(filePath, SCOPE), { cache: 'no-cache' });
  if (!response.ok) {
    return response;
  }
  const buffer = await response.arrayBuffer();
  const contentType = contentTypeOf(filePath) ?? response.headers.get('Content-Type') ?? 'application/octet-stream';
  await storeFile(await hashOf(buffer), buffer, filePath, contentType);
  return new Response(buffer, { headers: { 'Content-Type': contentType } });
};

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const path = request.method === 'GET' ? pathOf(request.url) : null;
  if (path !== null) {
    event.respondWith(respond(request, path));
  }
});
