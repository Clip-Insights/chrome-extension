/**
 * Serializes the sync steps that read and then write the same records (push
 * results, pulls, `content/` re-hydration), so one cannot undo another.
 * The service worker is a single instance, so an in-memory queue is enough.
 */
let tail: Promise<unknown> = Promise.resolve();

export function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  tail = run.catch(() => undefined);
  return run;
}
