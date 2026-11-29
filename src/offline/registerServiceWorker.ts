import { TReadOnlyProperty, TinyProperty } from 'scenerystack/axon';

// Registers the service worker (offline/sw.js, copied to sw.js when building) that lets the site work offline, and
// relays what it says about updates. Only in builds, since the dev server doesn't have one.
//
// Updates are never downloaded on their own (see sw.js): the worker looks for a newer build each time the app is opened
// (by fetching a small manifest), and the page offers it (see OfflineUpdateNode.ts). Applying it downloads the changed
// files, then the worker switches to the new build and the page reloads.

export type OfflineUpdateStatus =
  // No update known
  | { status: 'none' }
  // A newer build exists; switching to it means downloading `bytes`
  | { status: 'available'; bytes: number }
  | { status: 'downloading'; bytes: number; done: number }
  // Downloading failed (the installed version keeps working); it can be retried
  | { status: 'error' }
  // Switched to the new build, about to reload
  | { status: 'ready' };

const offlineUpdateStatusProperty = new TinyProperty<OfflineUpdateStatus>({ status: 'none' });
export const offlineUpdateStatus: TReadOnlyProperty<OfflineUpdateStatus> = offlineUpdateStatusProperty;

// If the worker goes quiet while downloading (browsers may stop idle workers), ask again: it continues where it was
const UPDATE_WATCHDOG_MS = 20000;
let watchdog: ReturnType<typeof setTimeout> | null = null;

const postToWorker = (message: { type: 'status' | 'update' }): boolean => {
  const controller = navigator.serviceWorker.controller;
  controller?.postMessage(message);
  return !!controller;
};

const resetWatchdog = () => {
  if (watchdog) {
    clearTimeout(watchdog);
    watchdog = null;
  }
  if (offlineUpdateStatusProperty.value.status === 'downloading') {
    watchdog = setTimeout(applyOfflineUpdate, UPDATE_WATCHDOG_MS);
  }
};

// Downloads the available update, then switches to it (reloading the page)
export const applyOfflineUpdate = (): void => {
  const status = offlineUpdateStatusProperty.value;
  if (status.status === 'available' || status.status === 'error' || status.status === 'downloading') {
    if (postToWorker({ type: 'update' })) {
      offlineUpdateStatusProperty.value = {
        status: 'downloading',
        bytes: 'bytes' in status ? status.bytes : 0,
        done: status.status === 'downloading' ? status.done : 0,
      };
      resetWatchdog();
    }
  }
};

export const registerServiceWorker = (): void => {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
      const data = event.data;
      if (data?.source !== 'slither-offline') {
        return;
      }
      if (data.status === 'ready') {
        offlineUpdateStatusProperty.value = { status: 'ready' };
        // Load the page afresh (rather than location.reload(), which can leave an iOS home-screen app on a black screen),
        // after a moment so the worker has finished up
        setTimeout(() => window.location.replace(window.location.href), 250);
      } else if (data.status === 'available' || data.status === 'downloading') {
        offlineUpdateStatusProperty.value =
          data.status === 'available' ?
            { status: 'available', bytes: data.bytes }
          : { status: 'downloading', bytes: data.bytes, done: data.done };
      } else if (data.status === 'error') {
        console.warn('Offline update failed:', data.message);
        offlineUpdateStatusProperty.value = { status: 'error' };
      } else if (data.status === 'none') {
        offlineUpdateStatusProperty.value = { status: 'none' };
      }
      resetWatchdog();
    });
    navigator.serviceWorker.startMessages();

    // Wait until the page has loaded (and had a moment to show the puzzle), since the first install downloads
    // everything for offline use, which would otherwise compete with the page's own loading
    const register = () => {
      setTimeout(() => {
        navigator.serviceWorker
          .register(new URL('sw.js', document.baseURI))
          .then(() => {
            // Hear about updates (the worker checks for a newer build, unless it did a moment ago). Uncontrolled pages
            // (the first visit) have just installed the latest build anyway.
            postToWorker({ type: 'status' });
          })
          .catch((e) => {
            console.warn('Service worker registration failed, so this will not work offline', e);
          });
      }, 1000);
    };
    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
    }

    // The offline cache has no expiry of its own (it's kept until an update replaces it), but browsers may evict
    // "best-effort" storage under storage pressure or after a while without visits (e.g. Safari after 7 days). Ask
    // for persistent storage so it's kept. Chromium decides silently (e.g. granting it to bookmarked or installed
    // sites), Firefox asks the user once; if it's denied, nothing else changes.
    navigator.storage?.persist?.().catch(() => {});
  }
};
