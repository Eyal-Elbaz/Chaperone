/**
 * Test files run concurrently in one process and share globalThis. Tests that
 * need a `chrome` global therefore take an exclusive lock: acquireChrome waits
 * for the previous holder, installs the stub, and returns a release function
 * that restores the previous value and lets the next waiter proceed.
 */
export async function acquireChrome(stub: unknown): Promise<() => void> {
  const g = globalThis as Record<string, unknown> & { __chaperoneChromeLock?: Promise<void> };
  const previous = g.__chaperoneChromeLock ?? Promise.resolve();
  let releaseLock!: () => void;
  const mine = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  g.__chaperoneChromeLock = previous.then(() => mine);
  await previous;
  const previousChrome = g.chrome;
  g.chrome = stub;
  return () => {
    g.chrome = previousChrome;
    releaseLock();
  };
}
