// Starts one of our module workers. They're entries of the main build (see vite.config.js), not `?worker` imports
// (which Vite bundles separately, each with its own copy of everything it imports), so the workers share chunks: most
// of all the pattern rule data (data/mixed-groups/), which is then only downloaded (and precached) once.
//
// `builtFile` is the worker's file in the build, next to the chunk this code ends up in. It's a string literal at each
// call site so that offline/vite-plugin-offline.js, which looks for referenced file names, precaches the worker.
export const createWorker = (sourcePath: string, builtFile: string): Worker => {
  const url = import.meta.env.DEV ? new URL(sourcePath, self.location.origin) : new URL(builtFile, import.meta.url);
  return new Worker(url, { type: 'module' });
};
