// Runs `fn` after every earlier call with the same key has finished, so a
// "check, then write" step can't interleave with another one for that key
// (e.g. a double tap sending two identical requests at once).
// Works within one Node process; each environment runs a single API process.
const tails = new Map<string, Promise<unknown>>();

export async function withKeyedLock<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    // Nobody queued behind us: drop the key so the map doesn't grow.
    if (tails.get(key) === tail) {
      tails.delete(key);
    }
  }
}

// Shared key for starting a break or busy state, used by every code path
// that creates a break record.
export const breakStartLockKey = (user: string) => `break-start:${user}`;
