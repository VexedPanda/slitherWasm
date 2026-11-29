import { createWorker } from './createWorker.ts';

import { TinyProperty } from 'scenerystack/axon';

let hintWorker: Worker | null = null;

export const hintWorkerLoadedProperty = new TinyProperty(false);

export const getHintWorker = (): Worker => {
  if (!hintWorker) {
    hintWorker = createWorker('/src/workers/hintWorker.ts', 'hintWorker.js');

    hintWorker?.addEventListener('message', (event) => {
      if (event.data.type === 'hint-worker-loaded') {
        hintWorkerLoadedProperty.value = true;
      }
    });
  }

  return hintWorker!;
};

// (Created on the first hint request rather than on startup: its pattern data takes memory that phones need, e.g. for
// large boards)
