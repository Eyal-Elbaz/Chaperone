/**
 * Access the extension API through globalThis. In a real extension `chrome`
 * is a global; resolving it from globalThis keeps the code testable when a
 * test installs a stub on globalThis (and avoids Bun's concurrent test-file
 * quirk where a module's bare global binding can differ from globalThis).
 */
export function chromeApi(): typeof chrome {
  return (globalThis as unknown as { chrome: typeof chrome }).chrome;
}
