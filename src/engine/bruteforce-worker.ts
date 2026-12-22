/** A warm worker thread of the brute force (see bruteforce-pool.ts): it loads the snapshot once, then runs one job per message. */
import { parentPort, workerData } from 'node:worker_threads';
import { loadSnapshot } from '../data.ts';
import { counted, orderSimulated, runPlanJob, runShard, scoreCombinations, setRowsOf, type BruteForcePlan, type PlanJob, type ScoredCombination, type WalkJob } from './bruteforce.ts';
import { rivenShard, type RivenShardJob } from './riven-picker.ts';

const { snapshotPath } = workerData as { snapshotPath?: string };

/** What the warm pool runs: a shard of the tree walk (#406), a GPU shortlist slice, a riven shard, or a slice of the simulated final order (#223), or a step of the planning (#227). */
type PoolJob = WalkJob | { kind: 'combinations'; plan: BruteForcePlan; limit: number; combinations: string[][] } | { kind: 'order'; plan: BruteForcePlan; ranked: ScoredCombination[] } | { kind: 'set-rows'; plan: BruteForcePlan; ranked: ScoredCombination[] } | RivenShardJob | PlanJob;

function runJob(job: PoolJob): unknown {
  if (job.kind === 'riven') return rivenShard(snapshot, job);
  const onProgress = (done: number): void => { port.postMessage({ type: 'progress', done }); };
  if (job.kind === 'plan-search' || job.kind === 'plan-exilus' || job.kind === 'plan-rank') return runPlanJob(snapshot, job, onProgress);
  if (job.kind === 'walk') return runShard(snapshot, job.plan, { ...job.options, onProgress });
  if (job.kind === 'set-rows') return setRowsOf(snapshot, job.plan, job.ranked, onProgress);
  if (job.kind === 'order') return orderSimulated(snapshot, job.plan, job.ranked, onProgress);
  return scoreCombinations(snapshot, job.plan, counted(job.combinations, onProgress), job.limit);
}

if (!parentPort) throw new Error('bruteforce-worker.ts only runs as a worker thread');
const port = parentPort;
const snapshot = loadSnapshot(snapshotPath);
port.on('message', (job: PoolJob) => {
  try {
    const result = runJob(job);
    port.postMessage({ type: 'done', result });
  } catch (error) {
    port.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
});
