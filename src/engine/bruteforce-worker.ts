/**
 * Brute-force work in a worker thread (see bruteforce.ts): one shard of the tree walk, or, as a
 * persistent worker, one job per message (see PoolJob).
 */
import { parentPort, workerData } from 'node:worker_threads';
import { loadSnapshot } from '../data.ts';
import { counted, orderSimulated, runPlanJob, runShard, scoreCombinations, setRowsOf, type BruteForcePlan, type PlanJob, type ScoredCombination } from './bruteforce.ts';
import { rivenShard, type RivenShardJob } from './riven-picker.ts';

const { plan, snapshotPath, shard, shards, limit, persistent, prune, floor, keepAbove, groupBound } = workerData as {
  plan: BruteForcePlan;
  snapshotPath?: string;
  shard: number;
  shards: number;
  limit: number;
  /** The shared floor and whether to prune by it (pruning.ts). */
  prune?: boolean;
  floor?: ArrayBufferLike;
  /** Builds with a lower estimate are not kept (BruteForceRequest.keepAbove). */
  keepAbove?: number;
  /** false: without the group ceiling (BruteForceRequest.groupBound). */
  groupBound?: boolean;
  /** Stay up and score `{ plan, limit, combinations }` messages instead of walking a tree. */
  persistent?: boolean;
};

/** What the warm pool runs: a GPU shortlist slice, a riven shard, or a slice of the simulated final order (#223), or a step of the planning (#227). */
type PoolJob = { kind: 'combinations'; plan: BruteForcePlan; limit: number; combinations: string[][]; shard: number; floor?: ArrayBufferLike; prune?: boolean } | { kind: 'order'; plan: BruteForcePlan; ranked: ScoredCombination[] } | { kind: 'set-rows'; plan: BruteForcePlan; ranked: ScoredCombination[] } | RivenShardJob | PlanJob;

function runJob(job: PoolJob): unknown {
  if (job.kind === 'riven') return rivenShard(snapshot, job);
  const onProgress = (done: number): void => { port.postMessage({ type: 'progress', done }); };
  if (job.kind === 'plan-search' || job.kind === 'plan-exilus' || job.kind === 'plan-rank') return runPlanJob(snapshot, job, onProgress);
  if (job.kind === 'set-rows') return setRowsOf(snapshot, job.plan, job.ranked, onProgress);
  if (job.kind === 'order') return orderSimulated(snapshot, job.plan, job.ranked, onProgress);
  return scoreCombinations(snapshot, job.plan, counted(job.combinations, onProgress), job.limit, job);
}

if (!parentPort) throw new Error('bruteforce-worker.ts only runs as a worker thread');
const port = parentPort;
const snapshot = loadSnapshot(snapshotPath);
if (persistent) {
  port.on('message', (job: PoolJob) => {
    try {
      const result = runJob(job);
      port.postMessage({ type: 'done', result });
    } catch (error) {
      port.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  });
} else {
  const result = runShard(snapshot, plan, { shard, shards, limit, prune, floor, keepAbove, groupBound, onProgress: (done) => { port.postMessage({ type: 'progress', done }); } });
  port.postMessage({ type: 'done', result });
}
