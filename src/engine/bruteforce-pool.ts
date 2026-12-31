/**
 * The warm worker pool of the brute force (see bruteforce-worker.ts for the job kinds): threads kept
 * between requests, one search at a time on them, released again when nobody has used them for a while.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

/**
 * A small young generation for the search threads when many run at once (#374). The engine allocates short-lived
 * objects on every step, and with V8's default nursery (16 MB or more) the threads stream them through memory and slow
 * each other down. Measured (Hek brute force, 20,000 evaluations, 8 threads): default 354-358 s, 2 MB 225-230 s.
 * Fewer threads keep V8's default: on CI's 4 vCPUs 2 MB was 0.78x and 8 MB 0.91x. A browser's Web Worker ignores it.
 */
export const workerLimits = (threads: number): { maxYoungGenerationSizeMb?: number } => (threads >= 8 ? { maxYoungGenerationSizeMb: 2 } : {});

/** Warm threads cost ~80 MB each (the idle release gives them back); nothing scales past a few dozen. */
const POOL_MAX = 64;

export const poolSettings = {
  /** How long idle workers are kept: long enough for back-to-back searches, short enough to give the memory back. */
  idleMs: 60_000,
  /**
   * End the idle workers before a tree walk starts its own. All workers of a Chromium tab share one 4 GB heap address
   * space (V8's pointer compression cage), and each collects only its own garbage, so two full sets come close to it
   * (#438). A Node thread has a heap of its own.
   */
  oneSetOnly: typeof process === 'undefined',
};

/** An aborted signal's reason as an Error (an AbortSignal's default reason already is one). */
export function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error(String(reason));
}

/**
 * Warm workers for the exact pass, per snapshot path: a thread spends ~0.4 s loading the snapshot,
 * longer than its share of a 20,000-build shortlist takes, so they are kept between requests.
 * Unref'd, so they never keep the process alive.
 */
const exactPool = new Map<string, Worker[]>();
let running = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** How many warm threads there are, over all snapshots. */
export function poolSize(): number {
  let size = 0;
  for (const pool of exactPool.values()) size += pool.length;
  return size;
}

/** Ends every warm worker, unless a search is on them. */
export function releasePool(): void {
  if (running > 0) return;
  for (const pool of exactPool.values()) for (const worker of pool.splice(0)) void worker.terminate();
  exactPool.clear();
}

/** Ends every warm worker once the pool has been unused for poolSettings.idleMs. */
function scheduleRelease(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(releasePool, poolSettings.idleMs);
  // Browser timers are plain numbers.
  (idleTimer as { unref?: () => void }).unref?.();
}

/** Takes a worker out of the pool (it is dead or being terminated), so no search is handed it. */
function drop(pool: Worker[], worker: Worker): void {
  const at = pool.indexOf(worker);
  if (at >= 0) pool.splice(at, 1);
}

/** Starts (or tops up) the exact-pass workers, e.g. while the GPU is still busy. */
export function warmExactPool(snapshotPath?: string, workers = availableParallelism()): Worker[] {
  const key = snapshotPath ?? '';
  const pool = exactPool.get(key) ?? [];
  exactPool.set(key, pool);
  while (pool.length < Math.min(workers, POOL_MAX)) {
    const worker = new Worker(new URL('./bruteforce-worker.ts', import.meta.url), { workerData: { snapshotPath, persistent: true }, resourceLimits: workerLimits(Math.min(workers, POOL_MAX)) });
    worker.unref();
    // A dying worker leaves the pool at once ('exit' follows a tick later); the next request starts a fresh one.
    // A Web Worker's error is not followed by an exit: end it, or it lives on unreachable (a no-op on Node).
    worker.on('error', () => { drop(pool, worker); void worker.terminate(); });
    worker.on('exit', () => { drop(pool, worker); });
    pool.push(worker);
  }
  scheduleRelease();
  return pool;
}

/**
 * Searches that use worker threads run one at a time, in arrival order. Two requests on the warm
 * pool would both listen for the first answer and take each other's results; two tree walks
 * would only fight over the cores.
 */
let searchQueue: Promise<unknown> = Promise.resolve();
export function queued<T>(work: () => Promise<T>): Promise<T> {
  const run = searchQueue.then(work);
  // A failed search must not stall the ones behind it.
  searchQueue = run.catch(() => undefined);
  return run;
}

/** Called with a job's index and its count so far, for jobs that post `{ type: 'progress', done }` messages. */
export type JobProgress = (job: number, done: number) => void;

/** The counts of `jobs` jobs added up for one progress callback (none without a callback). */
export function summedProgress(jobs: number, onProgress?: (done: number) => void): JobProgress | undefined {
  if (!onProgress) return undefined;
  const counts = new Array<number>(jobs).fill(0);
  return (job, done) => {
    counts[job] = done;
    onProgress(counts.reduce((sum, count) => sum + count, 0));
  };
}

/**
 * Runs one job per warm worker and collects the results. A stopped search (signal) does not start
 * when its turn comes, and one already running has its workers terminated and replaced.
 */
export function runOnPool<T>(snapshotPath: string | undefined, jobs: object[], signal?: AbortSignal, onProgress?: JobProgress): Promise<T[]> {
  return queued(async () => {
    signal?.throwIfAborted();
    running++;
    try {
      return await runJobs<T>(snapshotPath, jobs, signal, onProgress);
    } finally {
      running--;
      scheduleRelease();
    }
  });
}

async function runJobs<T>(snapshotPath: string | undefined, jobs: object[], signal?: AbortSignal, onProgress?: JobProgress): Promise<T[]> {
  const pool = warmExactPool(snapshotPath, jobs.length);
  const used = pool.slice(0, jobs.length);
  // A thread cannot be interrupted mid-job: it is terminated (its 'exit' rejects the job below) and leaves the pool.
  const stop = (): void => { for (const worker of used) { drop(pool, worker); void worker.terminate(); } };
  signal?.addEventListener('abort', stop, { once: true });
  const failures: Error[] = [];
  try {
    // Every job settles before the first failure is thrown: a worker still busy with a failed search's slice
    // would otherwise answer the next search's listener with the old result. The first failure ends the other workers.
    const settled = await Promise.allSettled(jobs.map((job, shard) => new Promise<T>((resolve, reject) => {
      const worker = used[shard];
      const fail = (error: Error): void => {
        reject(error);
        if (failures.push(error) === 1) stop();
      };
      const detach = (): void => { worker.off('message', done); worker.off('error', failed); worker.off('exit', exited); };
      const done = (message: { type: 'done'; result: T } | { type: 'error'; message: string } | { type: 'progress'; done: number }): void => {
        if (message.type === 'progress') { onProgress?.(shard, message.done); return; }
        detach();
        if (message.type === 'done') resolve(message.result);
        else fail(new Error(message.message));
      };
      const failed = (error: Error): void => { detach(); fail(error); };
      const exited = (): void => { detach(); fail(signal?.aborted ? abortReason(signal) : new Error('worker thread exited during a job')); };
      worker.on('message', done);
      worker.once('error', failed);
      worker.once('exit', exited);
      worker.postMessage(job);
    })));
    if (failures.length) throw failures[0];
    return settled.map((outcome) => (outcome as PromiseFulfilledResult<T>).value);
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
