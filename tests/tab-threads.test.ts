/** The GitHub Pages build's thread count and worker settings: a tab's workers share one heap limit (#438). */
import test from 'node:test';
import assert from 'node:assert/strict';

/** Runs `work` with a global replaced (undefined: as if it did not exist), and puts it back. */
async function withGlobal<T>(name: 'navigator' | 'process', value: unknown, work: () => Promise<T>): Promise<T> {
  const before = Object.getOwnPropertyDescriptor(globalThis, name);
  assert.ok(before);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    return await work();
  } finally {
    Object.defineProperty(globalThis, name, before);
  }
}

const shim = new URL('../src/pages/shims/os.js', import.meta.url).href;
const threads = (hardwareConcurrency: number | undefined): Promise<number> => withGlobal('navigator', { hardwareConcurrency }, async () => {
  const { availableParallelism } = await import(shim) as { availableParallelism: () => number };
  return availableParallelism();
});

void test('a tab starts at most 16 search threads, however many cores there are', async () => {
  assert.equal(await threads(28), 16);
  assert.equal(await threads(64), 16);
});

void test('a tab on a smaller machine uses every core, and 4 threads when the browser does not say', async () => {
  assert.equal(await threads(16), 16);
  assert.equal(await threads(6), 6);
  assert.equal(await threads(undefined), 4);
});

void test('without Node\'s process, as in a browser, only one set of workers is kept', async () => {
  const pool = new URL('../src/engine/bruteforce-pool.ts?tab', import.meta.url).href;
  const { poolSettings } = await withGlobal('process', undefined, async () => await import(pool) as { poolSettings: { oneSetOnly: boolean } });
  assert.equal(poolSettings.oneSetOnly, true);
});
