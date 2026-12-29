/*
 * Waits that end, for calls that may never do so: a request that gets no answer
 * does not fail by itself, and whoever awaits it shows a spinner forever.
 */
export type BoundedWaitResult<T> = { done: true; value: T } | { done: false };

/**
 * Waits for a promise during maxWaitMs at most. The work is not cancelled: the
 * caller can still use the promise when it ends later. A failure in time is
 * thrown, a later one is ignored.
 */
export async function waitAtMost<T>(
  promise: Promise<T>,
  maxWaitMs: number,
): Promise<BoundedWaitResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waitIsOver = new Promise<BoundedWaitResult<T>>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), maxWaitMs);
  });
  try {
    return await Promise.race([
      promise.then((value): BoundedWaitResult<T> => ({ done: true, value })),
      waitIsOver,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
